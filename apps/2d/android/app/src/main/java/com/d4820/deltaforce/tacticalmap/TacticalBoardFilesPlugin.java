package com.d4820.deltaforce.tacticalmap;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.Queue;
import java.util.concurrent.ConcurrentLinkedQueue;

@CapacitorPlugin(name = "TacticalBoardFiles")
public class TacticalBoardFilesPlugin extends Plugin {
    private static final int MAX_SHARED_BYTES = 32 * 1024 * 1024;
    private final Queue<Intent> pending = new ConcurrentLinkedQueue<>();

    @Override
    protected void handleOnNewIntent(Intent intent) {
        if (!Intent.ACTION_VIEW.equals(intent.getAction())) return;
        pending.add(intent);
        notifyListeners("sharedBoardAvailable", new JSObject());
    }

    @PluginMethod
    public void takeSharedBoard(PluginCall call) {
        Intent next = pending.poll();
        JSObject result = new JSObject();
        if (next != null) {
            Uri uri = next.getData();
            try {
                if (uri == null) throw new IOException("Missing readable attachment");
                result.put("content", readBoard(uri));
            } catch (BoardTooLargeException error) {
                result.put("error", "分享文件超过 32 MB，请保存到手机后，从应用内选择文件导入。");
            } catch (IOException | SecurityException error) {
                result.put("error", "无法读取分享的文件。请在聊天中下载该文件后重试，或保存到手机后导入。");
            }
        }
        call.resolve(result);
    }

    private String readBoard(Uri uri) throws IOException {
        try (InputStream input = getContext().getContentResolver().openInputStream(uri);
             ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            if (input == null) throw new IOException("Missing attachment stream");
            byte[] buffer = new byte[8192];
            int count;
            while ((count = input.read(buffer)) != -1) {
                if (count > MAX_SHARED_BYTES - output.size()) throw new BoardTooLargeException();
                output.write(buffer, 0, count);
            }
            return new String(output.toByteArray(), StandardCharsets.UTF_8);
        }
    }

    private static final class BoardTooLargeException extends IOException {}

    @PluginMethod
    public void openChatApp(PluginCall call) {
        String source = call.getString("source", "");
        String packageName = switch (source) {
            case "wechat" -> "com.tencent.mm";
            case "qq" -> "com.tencent.mobileqq";
            default -> null;
        };
        if (packageName == null) {
            call.reject("未知聊天应用。");
            return;
        }
        Intent launch = getContext().getPackageManager().getLaunchIntentForPackage(packageName);
        getActivity().runOnUiThread(() -> {
            try {
                if (launch == null) throw new ActivityNotFoundException();
                getActivity().startActivity(launch);
                call.resolve();
            } catch (ActivityNotFoundException | SecurityException error) {
                call.reject("未能打开聊天应用，请确认已安装，或从桌面打开。");
            }
        });
    }
}
