package com.d4820.deltaforce.tacticalmap;

import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import androidx.core.content.FileProvider;
import androidx.core.content.pm.PackageInfoCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.IOException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

@CapacitorPlugin(name = "UpdateInstaller")
public class UpdateInstallerPlugin extends Plugin {
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private int nextId;
    private Job job;

    private static final class Job {
        final int id;
        final UpdateInstallerTransfer.Spec spec;
        final UpdateInstallerTransfer transfer = new UpdateInstallerTransfer();
        String phase = "downloading";
        long received;
        String error;
        File file;

        Job(int id, UpdateInstallerTransfer.Spec spec) { this.id = id; this.spec = spec; }
        boolean active() { return phase.equals("downloading") || phase.equals("cancelling"); }
    }

    @PluginMethod
    public synchronized void start(PluginCall call) {
        if (job != null && job.active()) { call.reject("已有安装包正在下载。"); return; }
        Integer size = call.getInt("size");
        final UpdateInstallerTransfer.Spec spec;
        try {
            spec = UpdateInstallerTransfer.Spec.parse(call.getString("tag"), call.getString("installer"),
                size == null ? null : size.longValue(), call.getString("sha256"));
        } catch (IllegalArgumentException error) { call.reject(error.getMessage()); return; }
        Job next = new Job(++nextId, spec);
        job = next;
        Context context = getContext().getApplicationContext();
        worker.execute(() -> download(context, next));
        call.resolve(new JSObject().put("id", next.id));
    }

    private void download(Context context, Job next) {
        File file = null;
        String failure = null;
        try {
            removeExpiredInstallers(context.getCacheDir());
            file = next.transfer.download(context.getCacheDir(), next.spec, bytes -> {
                synchronized (this) { next.received = bytes; }
            });
            checkApkIdentity(context, file, next.spec.version());
        } catch (UpdateInstallerTransfer.Failure error) { failure = error.getMessage(); }
        catch (Exception error) { failure = "未能下载安装包，请检查网络和设备空间后重试。"; }
        synchronized (this) {
            if (next.transfer.isCancelled() || failure != null) {
                if (file != null) { file.delete(); file.getParentFile().delete(); }
                if (next.transfer.isCancelled()) next.phase = "cancelled";
                else { next.phase = "failed"; next.error = failure; }
            } else {
                next.file = file;
                next.phase = "ready";
            }
        }
    }

    private static void checkApkIdentity(Context context, File file, String expectedVersion) throws UpdateInstallerTransfer.Failure {
        PackageManager packages = context.getPackageManager();
        PackageInfo archive = packages.getPackageArchiveInfo(file.getAbsolutePath(), 0);
        try {
            PackageInfo installed = packages.getPackageInfo(context.getPackageName(), 0);
            if (archive != null && context.getPackageName().equals(archive.packageName)
                && expectedVersion.equals(archive.versionName)
                && PackageInfoCompat.getLongVersionCode(archive) > PackageInfoCompat.getLongVersionCode(installed)) return;
        } catch (PackageManager.NameNotFoundException ignored) { /* handled below */ }
        throw new UpdateInstallerTransfer.Failure("此 APK 不是当前应用的更新，或安装包版本号未递增。");
    }

    private static void removeExpiredInstallers(File cache) {
        long olderThan = System.currentTimeMillis() - 2L * 24 * 60 * 60 * 1000;
        File root = new File(cache, UpdateInstallerTransfer.DIRECTORY);
        File[] directories = root.listFiles((dir, name) -> name.matches("download-[0-9a-f-]{36}"));
        if (directories == null) return;
        for (File directory : directories) {
            if (directory.lastModified() >= olderThan) continue;
            File[] files = directory.listFiles((dir, name) -> name.equals("installer.part")
                || name.matches("deltaforce-tactical-map-[0-9A-Za-z.+-]+-android[A-Za-z-]*\\.apk"));
            if (files != null) for (File file : files) if (file.isFile()) file.delete();
            directory.delete();
        }
    }

    private Job find(PluginCall call) {
        Integer id = call.getInt("id");
        if (id != null && job != null && job.id == id) return job;
        call.reject("这次下载已结束，请重新下载。");
        return null;
    }

    @PluginMethod
    public synchronized void status(PluginCall call) {
        Job current = find(call);
        if (current == null) return;
        call.resolve(new JSObject().put("id", current.id).put("phase", current.phase).put("received", current.received)
            .put("total", current.spec.size()).put("error", current.error));
    }

    @PluginMethod
    public synchronized void cancel(PluginCall call) {
        Job current = find(call);
        if (current == null) return;
        stop(current);
        call.resolve();
    }

    private void stop(Job current) {
        if (current.phase.equals("downloading")) {
            current.phase = "cancelling";
            current.transfer.cancel();
        }
    }

    @PluginMethod
    public synchronized void openInstaller(PluginCall call) {
        Job current = find(call);
        if (current == null) return;
        if (!current.phase.equals("ready") || current.file == null) { call.reject("请先完成下载和校验。"); return; }
        worker.execute(() -> {
            try {
                if (!UpdateInstallerTransfer.verify(current.file, current.spec)) {
                    call.reject("安装包校验失败，请重新下载。"); return;
                }
            } catch (IOException error) { call.reject("找不到安装包，请重新下载。"); return; }
            getActivity().runOnUiThread(() -> launchSystemInstaller(call, current));
        });
    }

    private void launchSystemInstaller(PluginCall call, Job current) {
        try {
            Context context = getContext();
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !context.getPackageManager().canRequestPackageInstalls()) {
                Intent settings = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.fromParts("package", context.getPackageName(), null));
                getActivity().startActivity(settings);
                call.resolve(new JSObject().put("outcome", "permission_required"));
                return;
            }
            Uri uri = FileProvider.getUriForFile(context, context.getPackageName() + ".updateinstaller", current.file);
            Intent install = new Intent(Intent.ACTION_VIEW).setDataAndType(uri, "application/vnd.android.package-archive")
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            getActivity().startActivity(install);
            call.resolve(new JSObject().put("outcome", "opened"));
        } catch (ActivityNotFoundException | IllegalArgumentException | SecurityException error) {
            call.reject("未能打开系统安装程序，请在发布页手动下载安装包。");
        }
    }

    @Override
    protected synchronized void handleOnDestroy() {
        if (job != null) stop(job);
        worker.shutdown();
    }
}
