package com.melyqra.smartpremises.ui

import org.junit.Assert.assertEquals
import org.junit.Test

class IncidentFeedTest {
    @Test
    fun firstLoadDoesNotNotifyForHistoricalIncidents() {
        val result = newlyDetectedIncidentIds(
            previousIds = emptySet(),
            currentIds = listOf("historical"),
            hasLoadedBefore = false
        )

        assertEquals(emptySet<String>(), result)
    }

    @Test
    fun incidentArrivingAfterAnEmptyFirstLoadIsNew() {
        val result = newlyDetectedIncidentIds(
            previousIds = emptySet(),
            currentIds = listOf("new-incident"),
            hasLoadedBefore = true
        )

        assertEquals(setOf("new-incident"), result)
    }

    @Test
    fun existingIncidentsAreNotNotifiedAgain() {
        val result = newlyDetectedIncidentIds(
            previousIds = setOf("already-seen"),
            currentIds = listOf("already-seen", "new-incident"),
            hasLoadedBefore = true
        )

        assertEquals(setOf("new-incident"), result)
    }
}
