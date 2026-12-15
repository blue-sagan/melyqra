package com.melyqra.smartpremises.ui

/**
 * Returns incident IDs that arrived after the first successful feed load.
 *
 * The first response establishes the baseline and must not notify for
 * historical incidents. Once a baseline exists, an empty previous feed is
 * still a valid baseline, so the first later detection is notified.
 */
internal fun newlyDetectedIncidentIds(
    previousIds: Set<String>,
    currentIds: List<String>,
    hasLoadedBefore: Boolean
): Set<String> {
    if (!hasLoadedBefore) return emptySet()
    return currentIds.filterNot(previousIds::contains).toSet()
}
