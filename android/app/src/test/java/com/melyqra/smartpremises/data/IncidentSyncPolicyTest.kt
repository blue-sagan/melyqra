package com.melyqra.smartpremises.data

import org.junit.Assert.assertEquals
import org.junit.Test

class IncidentSyncPolicyTest {
    @Test
    fun firstRunOnlyEstablishesBaselineAndDoesNotAlertOldIncidents() {
        assertEquals(
            emptySet<String>(),
            IncidentSyncPolicy.newIncidentIds(emptySet(), listOf("old-1"), false)
        )
    }

    @Test
    fun laterRunsReturnOnlyPreviouslyUnseenIncidentIds() {
        assertEquals(
            setOf("new-2", "new-3"),
            IncidentSyncPolicy.newIncidentIds(setOf("old-1"), listOf("old-1", "new-2", "new-3"), true)
        )
    }

    @Test
    fun duplicateIdsAreReturnedOnlyOnce() {
        assertEquals(
            setOf("new-2"),
            IncidentSyncPolicy.newIncidentIds(setOf("old-1"), listOf("old-1", "new-2", "new-2"), true)
        )
    }
}
