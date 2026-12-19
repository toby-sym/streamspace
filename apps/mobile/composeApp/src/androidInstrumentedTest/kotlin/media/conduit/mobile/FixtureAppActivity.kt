package media.conduit.mobile

import android.content.Context
import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import media.conduit.mobile.foundation.ServerEndpoint

/** Test-only host for instrumented flows that must stay isolated from the hosted instance. */
class FixtureAppActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val baseUrl = requireNotNull(intent.getStringExtra(EXTRA_SERVER_URL))
        setContent { StreamspaceApp(ServerEndpoint(baseUrl, "Local test fixture")) }
    }

    companion object {
        private const val EXTRA_SERVER_URL = "fixture.server-url"

        fun intent(context: Context, endpoint: ServerEndpoint) =
            Intent(context, FixtureAppActivity::class.java)
                .putExtra(EXTRA_SERVER_URL, endpoint.baseUrl)
    }
}
