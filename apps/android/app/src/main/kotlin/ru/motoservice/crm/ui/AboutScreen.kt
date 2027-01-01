package ru.motoservice.crm.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import ru.motoservice.crm.BuildConfig
import ru.motoservice.crm.R
import java.io.IOException

/**
 * What the build writes into the app's assets: the libraries the app is built with, and the licence
 * texts that go along with them (#44, ThirdPartyNotices in apps/android/buildSrc).
 */
internal const val THIRD_PARTY_NOTICES = "THIRD-PARTY-NOTICES.txt"

/** The test tag of the About screen's list, which the notices are in. */
internal const val ABOUT_LIST = "about"

private sealed interface Notices {
    data object Loading : Notices

    data class Loaded(
        val paragraphs: List<String>,
    ) : Notices

    data object Unavailable : Notices
}

/** The app's version, then the licences of the libraries it is built with, which go along with it. */
@Composable
internal fun AboutScreen(
    onBack: () -> Unit,
    modifier: Modifier,
) {
    val context = LocalContext.current
    val notices by produceState<Notices>(Notices.Loading) {
        value =
            withContext(Dispatchers.IO) {
                try {
                    val text =
                        context.assets
                            .open(THIRD_PARTY_NOTICES)
                            .bufferedReader()
                            .use { it.readText() }
                    // A paragraph at a time, so that the list lays out only what shows of the long text.
                    Notices.Loaded(text.split("\n\n"))
                } catch (ignored: IOException) {
                    Notices.Unavailable
                }
            }
    }
    LazyColumn(
        modifier.testTag(ABOUT_LIST),
        contentPadding = PaddingValues(24.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        item { Text(stringResource(R.string.about_title), style = MaterialTheme.typography.headlineSmall) }
        item { Text(stringResource(R.string.home_version, BuildConfig.VERSION_NAME), style = MaterialTheme.typography.bodyLarge) }
        item { WideButton(R.string.back, onBack, primary = false) }
        item { Text(stringResource(R.string.about_licences), style = MaterialTheme.typography.titleMedium) }
        item { Text(stringResource(R.string.about_licences_hint), style = MaterialTheme.typography.bodyMedium) }
        when (val state = notices) {
            Notices.Loading -> item { CircularProgressIndicator() }
            Notices.Unavailable -> item { Text(stringResource(R.string.about_licences_unavailable)) }
            is Notices.Loaded ->
                items(state.paragraphs) { paragraph ->
                    // The rule between two libraries, too wide for a phone in characters.
                    if (paragraph.isNotEmpty() && paragraph.all { it == '=' }) {
                        HorizontalDivider()
                    } else {
                        Text(paragraph, style = MaterialTheme.typography.bodySmall, fontFamily = FontFamily.Monospace)
                    }
                }
        }
    }
}
