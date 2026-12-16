package com.melyqra.smartpremises.data

import android.content.Context

object IncidentSyncPolicy {
    fun shouldShowLocalNotification(fcmRegistered: Boolean): Boolean = !fcmRegistered

    fun newIncidentIds(previousIds: Set<String>, currentIds: List<String>, hasBaseline: Boolean): Set<String> {
        if (!hasBaseline) return emptySet()
        return currentIds.filterNot(previousIds::contains).toSet()
    }
}

class IncidentSyncStore(context: Context) {
    private val preferences = context.getSharedPreferences("incident_sync", Context.MODE_PRIVATE)

    fun claimNewIncidentIds(currentIds: List<String>): Set<String> = synchronized(lock) {
        val hasBaseline = preferences.getBoolean("has_baseline", false)
        val previous = preferences.getStringSet("incident_ids", emptySet()).orEmpty()
        val newlySeen = IncidentSyncPolicy.newIncidentIds(previous, currentIds, hasBaseline)
        val saved = preferences.edit()
            .putBoolean("has_baseline", true)
            .putStringSet("incident_ids", currentIds.toSet())
            .commit()
        if (saved) newlySeen else emptySet()
    }

    fun clear() {
        synchronized(lock) { preferences.edit().clear().commit() }
    }

    companion object {
        private val lock = Any()
    }
}
