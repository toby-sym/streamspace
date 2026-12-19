package media.conduit.mobile.foundation


enum class AppDestination(val label: String, val showInNavigation: Boolean = true) {
    Home("Home"),
    Search("Discover"),
    Library("Library"),
    Calendar("Calendar", showInNavigation = false),
    Profile("Settings"),
    ContinueWatching("Continue Watching", showInNavigation = false),
}

data class AppState(
    val endpoint: ServerEndpoint? = null,
    val destination: AppDestination = AppDestination.Home,
    val activeProfileId: String? = null,
    val notice: String? = null,
    val richActionsHintShown: Boolean = false,
)

sealed interface AppAction {
    data class Navigate(val destination: AppDestination) : AppAction
    data class SelectProfile(val profileId: String) : AppAction
    data object DismissNotice : AppAction
    data object RichActionsHintShown : AppAction
}

class AppStore(
    private val settings: SettingsStore,
    private val serverEndpoint: ServerEndpoint = DefaultServerEndpoint,
) {
    private val activeProfileKey = "account.active-profile.v1"

    var state: AppState = loadState()
        private set

    fun dispatch(action: AppAction): AppState {
        state = when (action) {
            is AppAction.Navigate -> state.copy(destination = action.destination)
            is AppAction.SelectProfile -> {
                settings.put(activeProfileKey, action.profileId)
                state.copy(activeProfileId = action.profileId)
            }
            AppAction.DismissNotice -> state.copy(notice = null)
            AppAction.RichActionsHintShown -> {
                settings.put("mobile.rich-actions-hint.v1", "true")
                state.copy(richActionsHintShown = true)
            }
        }
        return state
    }

    private fun loadState(): AppState {
        return AppState(
            endpoint = serverEndpoint,
            activeProfileId = settings.get(activeProfileKey),
            richActionsHintShown = settings.get("mobile.rich-actions-hint.v1") == "true",
        )
    }
}
