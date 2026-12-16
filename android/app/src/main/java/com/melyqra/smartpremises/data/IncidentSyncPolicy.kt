package com.melyqra.smartpremises.data

object IncidentSyncPolicy {
    fun newIncidentIds(previousIds: Set<String>, currentIds: List<String>, hasBaseline: Boolean): Set<String> {
        if (!hasBaseline) return emptySet()
        return currentIds.filterNot(previousIds::contains).toSet()
    }
}

class IncidentSyncStore(context: android.content.Context) {
    private val preferences = context.getSharedPreferences("incident_sync", android.content.Context.MODE_PRIVATE)

    fun claimNewIncidentIds(currentIds: List<String>): Set<String> = synchronized(lock) {
        val hasBaseline = preferences.getBoolean("has_baseline", false)
        val previous = preferences.getStringSet("incident_ids", emptySet()).orEmpty()
        val newlySeen = IncidentSyncPolicy.newIncidentIds(previous, currentIds, hasBaseline)
        preferences.edit()
            .putBoolean("has_baseline", true)
            .putStringSet("incident_ids", currentIds.toSet())
            .commit()
        newlySeen
    }

    companion object {
        private val lock = Any()
    }
}
