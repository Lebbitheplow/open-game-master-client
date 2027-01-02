package com.opendungeonmaster.app;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

/** When the world's notification shows (WorldService.wanted). */
public class WorldServiceTest {

    @Test
    public void thePlayersOwnWorldIsAnnouncedOnceTheyLeaveTheApp() {
        assertTrue(WorldService.wanted(true, false, true, false));
        assertFalse(WorldService.wanted(true, false, true, true));
    }

    @Test
    public void aServerTheAppWokeForItselfIsNeverAnnounced() {
        // A remote host's pages, or what Settings asked of the world.
        assertFalse(WorldService.wanted(true, false, false, false));
        assertFalse(WorldService.wanted(true, false, false, true));
    }

    @Test
    public void aSharedWorldIsAlwaysAnnounced() {
        assertTrue(WorldService.wanted(true, true, false, true));
        assertTrue(WorldService.wanted(true, true, true, false));
    }

    @Test
    public void aWorldThatIsDownIsNot() {
        assertFalse(WorldService.wanted(false, true, true, false));
    }
}
