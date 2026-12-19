package media.conduit.mobile.foundation

import kotlin.test.Test
import kotlin.test.assertEquals

class AppStoreTest {
    @Test
    fun appAlwaysUsesTheStreamspaceServerAndPreservesProfileSelection() {
        val settings = MemorySettingsStore()
        settings.put("server.endpoint.v1", "{\"baseUrl\":\"https://old.example.test\",\"label\":\"old\"}")
        settings.put("account.active-profile.v1", "profile-7")
        val store = AppStore(settings)

        assertEquals("https://streamspace.toby-sym.co.uk", store.state.endpoint?.baseUrl)
        assertEquals("profile-7", store.state.activeProfileId)

        assertEquals("https://streamspace.toby-sym.co.uk", store.state.endpoint?.baseUrl)
        assertEquals("profile-7", store.state.activeProfileId)
        assertEquals("https://streamspace.toby-sym.co.uk", AppStore(settings).state.endpoint?.baseUrl)
    }

    @Test
    fun selectedProfilePersistsLocally() {
        val settings = MemorySettingsStore()
        val store = AppStore(settings)
        store.dispatch(AppAction.SelectProfile("profile-7"))
        assertEquals("profile-7", AppStore(settings).state.activeProfileId)
    }

    @Test
    fun richActionsHintIsOnlyShownOnce() {
        val settings = MemorySettingsStore()
        val store = AppStore(settings)

        assertEquals(false, store.state.richActionsHintShown)
        assertEquals(true, store.dispatch(AppAction.RichActionsHintShown).richActionsHintShown)
        assertEquals(true, AppStore(settings).state.richActionsHintShown)
        assertEquals(true, store.dispatch(AppAction.RichActionsHintShown).richActionsHintShown)
    }
}
