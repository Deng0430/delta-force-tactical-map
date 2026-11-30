package com.d4820.deltaforce.tacticalmap;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.UUID;
import java.util.concurrent.CancellationException;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.LongConsumer;
import java.util.regex.Pattern;
import javax.net.ssl.HttpsURLConnection;

final class UpdateInstallerTransfer {
    static final String DIRECTORY = "app-updates";
    private static final long MAX_BYTES = 512L * 1024 * 1024;
    private static final Pattern VERSION = Pattern.compile("(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)(?:-([0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*))?(?:\\+[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?");
    private static final Pattern SHA256 = Pattern.compile("[0-9a-fA-F]{64}");
    private static final String[] ANDROID_SUFFIXES = {"android-release.apk", "android.apk", "android-clean-debug.apk", "android-debug.apk"};
    private static final String INVALID_CONTENT = "安装包校验失败，请重新下载。";

    record Spec(String tag, String filename, String version, long size, String sha256) {
        static Spec parse(String tag, String filename, Long size, String sha256) {
            if (tag == null || tag.length() > 101 || filename == null || size == null || size < 1 || size > MAX_BYTES
                    || sha256 == null || !SHA256.matcher(sha256).matches()) {
                throw new IllegalArgumentException("无效的 Android 安装包信息。");
            }
            String version = tag.startsWith("v") ? tag.substring(1) : tag;
            var match = VERSION.matcher(version);
            if (version.length() > 100 || !match.matches()) throw new IllegalArgumentException("无效的安装包版本。");
            if (match.group(4) != null) {
                for (String id : match.group(4).split("\\.")) {
                    if (id.matches("0[0-9]+")) throw new IllegalArgumentException("无效的安装包版本。");
                }
            }
            for (String suffix : ANDROID_SUFFIXES) {
                if (filename.equals("deltaforce-tactical-map-" + version + "-" + suffix)) {
                    return new Spec(tag, filename, version, size, sha256);
                }
            }
            throw new IllegalArgumentException("无效的 Android 安装包文件名。");
        }

        URI url() {
            return URI.create("https://github.com/Deng0430/delta-force-tactical-map/releases/download/" + tag + "/" + filename);
        }
    }

    private final AtomicReference<HttpsURLConnection> active = new AtomicReference<>();
    private volatile boolean cancelled;

    void cancel() {
        cancelled = true;
        HttpsURLConnection connection = active.get();
        if (connection != null) CompletableFuture.runAsync(connection::disconnect);
    }

    boolean isCancelled() { return cancelled; }

    private void checkCancelled() {
        if (cancelled) throw new CancellationException();
    }

    static boolean trustedRedirect(URI uri) {
        return "https".equalsIgnoreCase(uri.getScheme()) && uri.getRawUserInfo() == null
            && (uri.getPort() == -1 || uri.getPort() == 443)
            && ("release-assets.githubusercontent.com".equalsIgnoreCase(uri.getHost())
                || "objects.githubusercontent.com".equalsIgnoreCase(uri.getHost()));
    }

    File download(File cache, Spec spec, LongConsumer progress) throws IOException {
        URI url = spec.url();
        for (int redirects = 0; redirects <= 4; redirects++) {
            checkCancelled();
            HttpsURLConnection connection = (HttpsURLConnection) url.toURL().openConnection();
            connection.setConnectTimeout(15_000);
            connection.setReadTimeout(25_000);
            connection.setInstanceFollowRedirects(false);
            connection.setUseCaches(false);
            connection.setRequestProperty("Accept-Encoding", "identity");
            active.set(connection);
            try {
                checkCancelled();
                int status = connection.getResponseCode();
                if (status == 301 || status == 302 || status == 303 || status == 307 || status == 308) {
                    String location = connection.getHeaderField("Location");
                    URI next = location == null ? null : url.resolve(location);
                    if (next == null || !trustedRedirect(next)) throw new Failure("下载地址无效，请查看发布页。");
                    url = next;
                    continue;
                }
                if (status != 200) throw new Failure("无法下载安装包（HTTP " + status + "）。");
                long length = connection.getContentLengthLong();
                if (length != -1 && length != spec.size()) throw new Failure(INVALID_CONTENT);
                try (InputStream input = connection.getInputStream()) { return save(cache, spec, input, progress); }
            } finally {
                active.compareAndSet(connection, null);
                connection.disconnect();
            }
        }
        throw new Failure("下载地址跳转过多，请查看发布页。");
    }

    File save(File cache, Spec spec, InputStream input, LongConsumer progress) throws IOException {
        File root = new File(cache, DIRECTORY);
        if (!root.isDirectory() && !root.mkdirs()) throw new Failure("无法保存安装包，请确认设备空间后重试。");
        File directory = new File(root, "download-" + UUID.randomUUID());
        if (!directory.mkdir()) throw new Failure("无法保存安装包，请确认设备空间后重试。");
        File partial = new File(directory, "installer.part");
        File installer = new File(directory, spec.filename());
        boolean ready = false;
        try {
            MessageDigest digest = newDigest();
            long received = 0;
            try (FileOutputStream output = new FileOutputStream(partial)) {
                byte[] buffer = new byte[64 * 1024];
                int count;
                while ((count = input.read(buffer)) != -1) {
                    checkCancelled();
                    received += count;
                    if (received > spec.size()) throw new Failure(INVALID_CONTENT);
                    output.write(buffer, 0, count);
                    digest.update(buffer, 0, count);
                    progress.accept(received);
                }
                checkCancelled();
                if (received != spec.size() || !matches(digest, spec.sha256())) throw new Failure(INVALID_CONTENT);
                output.getFD().sync();
            }
            if (!partial.renameTo(installer)) throw new Failure("无法保存安装包，请确认设备空间后重试。");
            ready = true;
            return installer;
        } finally {
            if (!ready) { partial.delete(); directory.delete(); }
        }
    }

    static boolean verify(File file, Spec spec) throws IOException {
        if (file.length() != spec.size()) return false;
        MessageDigest digest = newDigest();
        try (FileInputStream input = new FileInputStream(file)) {
            byte[] buffer = new byte[64 * 1024];
            int count;
            long size = 0;
            while ((count = input.read(buffer)) != -1) {
                size += count;
                if (size > spec.size()) return false;
                digest.update(buffer, 0, count);
            }
            return size == spec.size() && matches(digest, spec.sha256());
        }
    }

    private static boolean matches(MessageDigest digest, String sha256) {
        byte[] expected = new byte[32];
        for (int i = 0; i < expected.length; i++) {
            expected[i] = (byte) Integer.parseInt(sha256.substring(i * 2, i * 2 + 2), 16);
        }
        return MessageDigest.isEqual(digest.digest(), expected);
    }

    private static MessageDigest newDigest() {
        try { return MessageDigest.getInstance("SHA-256"); }
        catch (NoSuchAlgorithmException impossible) { throw new IllegalStateException(impossible); }
    }

    static final class Failure extends IOException {
        Failure(String message) { super(message); }
    }
}
