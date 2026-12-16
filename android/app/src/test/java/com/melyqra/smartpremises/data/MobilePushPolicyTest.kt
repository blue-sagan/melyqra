package com.melyqra.smartpremises.data

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class MobilePushPolicyTest {
    @Test
    fun keepsPreviousRegistrationWhenNewRegistrationHasNotBeenCreated() {
        assertFalse(MobilePushRegistrationPolicy.shouldDeletePrevious("old-id", "old-id"))
    }

    @Test
    fun deletesPreviousRegistrationOnlyAfterNewRegistrationHasDifferentId() {
        assertTrue(MobilePushRegistrationPolicy.shouldDeletePrevious("old-id", "new-id"))
    }

    @Test
    fun doesNotDeleteWhenThereWasNoPreviousRegistration() {
        assertFalse(MobilePushRegistrationPolicy.shouldDeletePrevious(null, "new-id"))
        assertFalse(MobilePushRegistrationPolicy.shouldDeletePrevious("", "new-id"))
    }
}
