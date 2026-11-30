package com.d4820.deltaforce.tacticalmap;

import android.app.Activity;
import android.content.Intent;
import android.content.ClipData;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.view.View;
import android.view.ViewTreeObserver;

import androidx.core.splashscreen.SplashScreen;

/**
 * Owns the Android system splash in the launcher's current orientation. The WebView Activity is
 * started only after this lightweight window has drawn and received focus, so Android never has
 * to rotate the splash surface and create the WebView surface in the same transition.
 */
public class LauncherActivity extends Activity {
    private boolean mainActivityStarted = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        SplashScreen splashScreen = SplashScreen.installSplashScreen(this);
        // The emulator failure leaves the platform splash reveal leash alive. Remove the splash
        // surface as soon as Android hands it to us; the native launch surface below remains dark.
        splashScreen.setOnExitAnimationListener(provider -> provider.remove());
        super.onCreate(savedInstanceState);

        View launchSurface = new View(this);
        launchSurface.setBackgroundColor(Color.rgb(2, 11, 16));
        setContentView(launchSurface);

        launchSurface.getViewTreeObserver().addOnPreDrawListener(new ViewTreeObserver.OnPreDrawListener() {
            @Override
            public boolean onPreDraw() {
                launchSurface.getViewTreeObserver().removeOnPreDrawListener(this);
                launchSurface.postOnAnimation(LauncherActivity.this::startMainActivity);
                return true;
            }
        });
    }

    private void startMainActivity() {
        if (mainActivityStarted || isFinishing()) return;
        mainActivityStarted = true;

        Intent intent = new Intent(this, MainActivity.class);
        intent.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        Uri sharedFile = sharedFileUri(getIntent());
        if (sharedFile != null && "content".equals(sharedFile.getScheme())
            && checkUriPermission(sharedFile, android.os.Process.myPid(), android.os.Process.myUid(),
                Intent.FLAG_GRANT_READ_URI_PERMISSION) == android.content.pm.PackageManager.PERMISSION_GRANTED) {
            intent.setAction(Intent.ACTION_VIEW);
            intent.setData(sharedFile);
            intent.setClipData(ClipData.newRawUri("战术包", sharedFile));
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        } else if (Intent.ACTION_VIEW.equals(getIntent().getAction()) || Intent.ACTION_SEND.equals(getIntent().getAction())) {
            intent.setAction(Intent.ACTION_VIEW);
        }
        startActivity(intent);
        finish();
        overridePendingTransition(0, 0);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
    }

    @SuppressWarnings("deprecation")
    private static Uri sharedFileUri(Intent intent) {
        if (Intent.ACTION_VIEW.equals(intent.getAction())) return intent.getData();
        if (!Intent.ACTION_SEND.equals(intent.getAction())) return null;
        // 分享应用可能使用 EXTRA_STREAM 或 ClipData 传递同一个文件。
        Object stream = intent.getParcelableExtra(Intent.EXTRA_STREAM);
        if (stream instanceof Uri) return (Uri) stream;
        ClipData clip = intent.getClipData();
        return clip == null || clip.getItemCount() != 1 ? null : clip.getItemAt(0).getUri();
    }
}
