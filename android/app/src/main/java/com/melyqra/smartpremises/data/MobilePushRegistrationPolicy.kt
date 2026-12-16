package com.melyqra.smartpremises.data

object MobilePushRegistrationPolicy {
    fun shouldDeletePrevious(previousId: String?, registeredId: String): Boolean =
        !previousId.isNullOrBlank() && previousId != registeredId
}
