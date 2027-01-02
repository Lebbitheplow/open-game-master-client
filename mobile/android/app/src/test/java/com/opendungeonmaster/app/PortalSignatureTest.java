package com.opendungeonmaster.app;

import static org.junit.Assert.assertEquals;

import org.junit.Test;

/**
 * The portal cookies' signature (WorldRuntime.portalSignature). The expected
 * values were made with the server's own portalSignature (its
 * src/lib/portal.ts), whose portalFromCookies accepts them.
 */
public class PortalSignatureTest {

    @Test
    public void matchesWhatTheServerChecks() throws Exception {
        String secret = WorldRuntime.portalSecretFor("test-db-key");
        assertEquals("345be1998f095934b3d35ac9b69c7752a9710a231790a7efa63047594e83a841", secret);
        assertEquals(
            "OThBPXrdoRCokRGLLyA1DEV6fTYk1ipW-_qMI31Xrd0",
            WorldRuntime.portalSignatureFor(
                secret,
                "https://play-abcd.example.com",
                "abcdefghijklmnopqrstuvwxyz0123456789_-"
            )
        );
    }
}
