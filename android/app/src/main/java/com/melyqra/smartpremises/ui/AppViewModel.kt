package com.melyqra.smartpremises.ui

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.melyqra.smartpremises.data.ApiConfig
import com.melyqra.smartpremises.data.ApiFactory
import com.melyqra.smartpremises.data.Incident
import com.melyqra.smartpremises.data.IncidentSyncPolicy
import com.melyqra.smartpremises.data.IncidentSyncStore
import com.melyqra.smartpremises.data.IncidentSyncWork
import com.melyqra.smartpremises.data.IncidentUpdate
import com.melyqra.smartpremises.data.MobilePushRegistrationStore
import com.melyqra.smartpremises.data.SiteOption
import com.melyqra.smartpremises.data.EscalationContactOption
import com.google.firebase.FirebaseApp
import com.melyqra.smartpremises.data.SecureTokenStore
import com.melyqra.smartpremises.data.SupabaseAuthManager
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

data class AppState(
    val connected: Boolean = false,
    val needsOnboarding: Boolean = false,
    val accountSetupComplete: Boolean = false,
    val baseUrl: String = "http://10.0.2.2:8080",
    val apiKey: String = "",
    val incidents: List<Incident> = emptyList(),
    val loading: Boolean = false,
    val error: String? = null,
    val hasLoadedIncidents: Boolean = false,
    val sites: List<SiteOption> = emptyList(),
    val pushContacts: List<EscalationContactOption> = emptyList(),
    val pushSiteId: String = "",
    val pushContactId: String = "",
    val pushStatus: String? = null
)

class AppViewModel(application: Application) : AndroidViewModel(application) {
    private val store = SecureTokenStore(application)
    private val authManager = SupabaseAuthManager(application)
    private val incidentSyncStore = IncidentSyncStore(application)
    private val mobilePushStore = MobilePushRegistrationStore(application)
    private val _state = MutableStateFlow(AppState())
    val state: StateFlow<AppState> = _state.asStateFlow()

    private var pollJob: Job? = null
    private var refreshJob: Job? = null

    init {
        mobilePushStore.target()?.let { (site, contact) ->
            _state.value = _state.value.copy(pushSiteId = site, pushContactId = contact)
        }
        viewModelScope.launch {
            val session = authManager.validSession()
            if (session != null) {
                _state.value = _state.value.copy(baseUrl = session.baseUrl, apiKey = session.accessToken)
                if (session.baseUrl.isNotBlank()) {
                    connect(session.baseUrl, session.accessToken, persist = false)
                } else if (authManager.hasActiveMembership(session)) {
                    accountSetupComplete()
                } else {
                    beginOnboarding(session.baseUrl, session.accessToken)
                }
            } else {
                store.read()?.let { (url, key) ->
                    if (!key.trimStart().startsWith("{")) {
                        _state.value = _state.value.copy(baseUrl = url, apiKey = key)
                        connect(url, key, persist = false)
                    }
                }
            }
        }
    }

    fun setAuthError(message: String) {
        _state.value = _state.value.copy(loading = false, error = message)
    }

    fun beginOnboarding(baseUrl: String, accessToken: String) {
        _state.value = _state.value.copy(
            connected = false,
            needsOnboarding = true,
            accountSetupComplete = false,
            baseUrl = baseUrl,
            apiKey = accessToken,
            loading = false,
            error = null
        )
    }

    fun accountSetupComplete() {
        _state.value = _state.value.copy(
            needsOnboarding = false,
            accountSetupComplete = true,
            loading = false,
            error = null
        )
    }

    fun connect(rawUrl: String, rawKey: String, persist: Boolean = true) {
        viewModelScope.launch {
            _state.value = _state.value.copy(loading = true, error = null)
            try {
                val url = ApiConfig.normalizeBaseUrl(rawUrl)
                val key = authManager.validSession()?.accessToken ?: rawKey.trim()
                require(key.isNotBlank()) { "Sign in with Google to continue." }

                val api = ApiFactory.create(url)
                val response = api.sites("Bearer $key")
                if (!response.isSuccessful) {
                    val details = response.errorBody()?.string().orEmpty()
                    if (response.code() == 403 && details.contains("No active organisation membership")) {
                        _state.value = _state.value.copy(
                            connected = false,
                            needsOnboarding = true,
                            baseUrl = url,
                            apiKey = key,
                            loading = false,
                            error = null
                        )
                        return@launch
                    }
                    throw IllegalStateException(
                        "Sign-in failed (${response.code()}). ${details.take(240)}"
                    )
                }
                val sites = response.body().orEmpty()
                val savedTarget = mobilePushStore.target()
                val selectedSite = savedTarget?.first?.takeIf { saved -> sites.any { it.id == saved } }
                    ?: sites.firstOrNull()?.id.orEmpty()
                val contacts = if (selectedSite.isNotBlank()) {
                    api.escalationContacts("Bearer $key", selectedSite)
                } else emptyList()
                val selectedContact = savedTarget?.second?.takeIf { saved ->
                    contacts.any { it.id == saved && it.enabled && it.notifyPush }
                } ?: contacts.firstOrNull { it.enabled && it.notifyPush }?.id.orEmpty()

                if (persist) store.save(url, key)
                refreshJob?.cancel()
                _state.value = _state.value.copy(
                    connected = true,
                    needsOnboarding = false,
                    baseUrl = url,
                    apiKey = key,
                    incidents = emptyList(),
                    hasLoadedIncidents = false,
                    sites = sites,
                    pushContacts = contacts,
                    pushSiteId = selectedSite,
                    pushContactId = selectedContact,
                    loading = false,
                    error = null
                )
                IncidentSyncWork.enqueue(getApplication())
                if (savedTarget != null
                    && savedTarget != (selectedSite to selectedContact)
                    && mobilePushStore.isRegistered()
                ) {
                    runCatching { mobilePushStore.unregister() }
                    _state.value = _state.value.copy(pushStatus = "Saved push recipient is no longer available. Choose a recipient and register again.")
                }
                if (FirebaseApp.getApps(getApplication()).isNotEmpty()
                    && mobilePushStore.isRegistered()
                    && savedTarget == (selectedSite to selectedContact)
                    && selectedSite.isNotBlank()
                    && selectedContact.isNotBlank()
                ) {
                    runCatching { mobilePushStore.registerCurrentToken() }
                        .onSuccess { _state.value = _state.value.copy(pushStatus = it) }
                        .onFailure { _state.value = _state.value.copy(pushStatus = it.message) }
                }
                refresh()
                startPolling()
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                _state.value = _state.value.copy(
                    connected = false,
                    loading = false,
                    error = error.message ?: "Unable to connect"
                )
            }
        }
    }

    fun refresh() {
        val current = _state.value
        if (!current.connected || refreshJob?.isActive == true) return

        refreshJob = viewModelScope.launch {
            try {
                val token = currentApiToken()
                val incidents = ApiFactory.create(current.baseUrl).incidents(
                    authorization = "Bearer $token",
                    status = "open",
                    limit = 100
                )

                val latest = _state.value
                val newIds = incidentSyncStore.claimNewIncidentIds(incidents.map { it.id })
                _state.value = latest.copy(
                    incidents = incidents,
                    hasLoadedIncidents = true,
                    error = null
                )

                if (IncidentSyncPolicy.shouldShowLocalNotification(mobilePushStore.isRegistered())) {
                    incidents.filter { it.id in newIds }.forEach {
                        IncidentNotifier.show(getApplication(), it)
                    }
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                _state.value = _state.value.copy(
                    error = error.message ?: "Unable to refresh incidents"
                )
            }
        }
    }

    fun updateIncident(incident: Incident, status: String) {
        val current = _state.value
        if (!current.connected) return

        viewModelScope.launch {
            try {
                val token = currentApiToken()
                val response = ApiFactory.create(current.baseUrl).updateIncident(
                    authorization = "Bearer $token",
                    id = incident.id,
                    update = IncidentUpdate(status)
                )
                if (!response.isSuccessful) {
                    throw IllegalStateException(
                        "Incident update failed (${response.code()})"
                    )
                }
                refresh()
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                _state.value = _state.value.copy(
                    error = error.message ?: "Unable to update incident"
                )
            }
        }
    }

    fun selectPushSite(siteId: String) {
        val current = _state.value
        if (siteId == current.pushSiteId) return
        _state.value = current.copy(
            pushSiteId = siteId,
            pushContacts = emptyList(),
            pushContactId = "",
            pushStatus = null
        )
        viewModelScope.launch {
            try {
                val token = currentApiToken()
                val contacts = ApiFactory.create(current.baseUrl).escalationContacts(
                    "Bearer $token", siteId
                )
                val selected = contacts.firstOrNull { it.enabled && it.notifyPush }?.id.orEmpty()
                _state.value = _state.value.copy(pushContacts = contacts, pushContactId = selected)
            } catch (error: Exception) {
                _state.value = _state.value.copy(pushStatus = error.message ?: "Unable to load escalation contacts.")
            }
        }
    }

    fun selectPushContact(contactId: String) {
        _state.value = _state.value.copy(pushContactId = contactId, pushStatus = null)
    }

    fun registerMobilePushTarget() {
        val current = _state.value
        val site = current.pushSiteId
        val contact = current.pushContactId
        if (site.isBlank() || contact.isBlank()) {
            _state.value = current.copy(pushStatus = "Choose a site and an enabled push recipient.")
            return
        }
        mobilePushStore.saveTarget(site, contact)
        _state.value = current.copy(pushStatus = "Registering this device…")
        viewModelScope.launch {
            runCatching { mobilePushStore.registerCurrentToken() }
                .onSuccess { _state.value = _state.value.copy(pushStatus = it) }
                .onFailure { _state.value = _state.value.copy(pushStatus = it.message ?: "Push registration failed.") }
        }
    }

    fun signOut() {
        pollJob?.cancel()
        refreshJob?.cancel()
        IncidentSyncWork.cancel(getApplication())
        viewModelScope.launch {
            runCatching { mobilePushStore.unregister() }
            incidentSyncStore.clear()
            authManager.signOut()
            store.clear()
            _state.value = AppState()
        }
    }

    private suspend fun currentApiToken(): String {
        val session = authManager.validSession()
        if (session != null) {
            _state.value = _state.value.copy(apiKey = session.accessToken)
            return session.accessToken
        }
        return _state.value.apiKey
    }

    private fun startPolling() {
        pollJob?.cancel()
        pollJob = viewModelScope.launch {
            while (isActive) {
                delay(15_000)
                refresh()
            }
        }
    }
}
