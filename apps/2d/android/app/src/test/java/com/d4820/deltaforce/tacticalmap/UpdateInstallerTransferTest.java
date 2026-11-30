package com.d4820.deltaforce.tacticalmap;

import org.junit.Assume;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.util.HexFormat;
import java.util.concurrent.CancellationException;
import java.util.concurrent.atomic.AtomicLong;

import static org.junit.Assert.*;

public class UpdateInstallerTransferTest {
    @Rule public TemporaryFolder temporary = new TemporaryFolder();

    private UpdateInstallerTransfer.Spec spec(byte[] bytes) throws Exception {
        String hash = HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
        return UpdateInstallerTransfer.Spec.parse("v0.2.1-beta.2", "deltaforce-tactical-map-0.2.1-beta.2-android-debug.apk", (long) bytes.length, hash);
    }

    @Test public void onlyOfficialAndroidAssetNamesAndRedirectsAreAllowed() throws Exception {
        var expected = spec(new byte[]{1, 2, 3});
        assertEquals("https://github.com/Deng0430/delta-force-tactical-map/releases/download/v0.2.1-beta.2/deltaforce-tactical-map-0.2.1-beta.2-android-debug.apk", expected.url().toString());
        assertThrows(IllegalArgumentException.class, () -> UpdateInstallerTransfer.Spec.parse(expected.tag(), "../x.apk", 3L, expected.sha256()));
        assertThrows(IllegalArgumentException.class, () -> UpdateInstallerTransfer.Spec.parse("../v0.2.1-beta.2", expected.filename(), 3L, expected.sha256()));
        assertTrue(UpdateInstallerTransfer.trustedRedirect(URI.create("https://release-assets.githubusercontent.com/package")));
        assertFalse(UpdateInstallerTransfer.trustedRedirect(URI.create("https://release-assets.githubusercontent.com.example.org/package")));
        assertFalse(UpdateInstallerTransfer.trustedRedirect(URI.create("https://wrong@release-assets.githubusercontent.com/package")));
        assertFalse(UpdateInstallerTransfer.trustedRedirect(URI.create("http://release-assets.githubusercontent.com/package")));
        assertFalse(UpdateInstallerTransfer.trustedRedirect(URI.create("https://release-assets.githubusercontent.com:8443/package")));
    }

    @Test public void completeFileIsExposedOnlyAfterVerification() throws Exception {
        byte[] bytes = "verified payload".getBytes(StandardCharsets.UTF_8);
        var expected = spec(bytes);
        var progress = new AtomicLong();
        File file = new UpdateInstallerTransfer().save(temporary.getRoot(), expected, new ByteArrayInputStream(bytes), progress::set);
        assertEquals(bytes.length, progress.get());
        assertEquals(expected.filename(), file.getName());
        assertTrue(UpdateInstallerTransfer.verify(file, expected));
        bytes[0] ^= 1;
        Files.write(file.toPath(), bytes);
        assertFalse(UpdateInstallerTransfer.verify(file, expected));
    }

    @Test public void damagedTruncatedOversizedAndCancelledTransfersLeaveNoFiles() throws Exception {
        byte[] bytes = new byte[]{1, 2, 3};
        var expected = spec(bytes);
        File cache = temporary.getRoot();
        for (byte[] wrong : new byte[][]{ new byte[]{1, 2}, new byte[]{1, 2, 3, 4}, new byte[]{1, 2, 0} }) {
            assertThrows(UpdateInstallerTransfer.Failure.class,
                () -> new UpdateInstallerTransfer().save(cache, expected, new ByteArrayInputStream(wrong), ignored -> {}));
        }
        var transfer = new UpdateInstallerTransfer();
        assertThrows(CancellationException.class,
            () -> transfer.save(cache, expected, new ByteArrayInputStream(bytes), ignored -> transfer.cancel()));
        assertEquals(0, new File(cache, UpdateInstallerTransfer.DIRECTORY).list().length);
    }

    @Test public void downloadsAndVerifiesALiveAndroidReleaseAssetWhenRequested() throws Exception {
        String tag = System.getenv("DF_UPDATE_SMOKE_TAG");
        Assume.assumeTrue(tag != null);
        String version = tag.startsWith("v") ? tag.substring(1) : tag;
        var expected = UpdateInstallerTransfer.Spec.parse(tag,
            "deltaforce-tactical-map-" + version + "-android-debug.apk", Long.parseLong(System.getenv("DF_UPDATE_SMOKE_SIZE")),
            System.getenv("DF_UPDATE_SMOKE_SHA256"));
        var progress = new AtomicLong();
        File file = new UpdateInstallerTransfer().download(temporary.getRoot(), expected, progress::set);
        assertEquals(expected.size(), progress.get());
        assertTrue(UpdateInstallerTransfer.verify(file, expected));
    }
}
