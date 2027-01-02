package ru.motoservice.crm.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.padding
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
        val pieces: List<Piece>,
    ) : Notices

    data object Unavailable : Notices
}

/** A paragraph of the notices, or a part of a long one: [opensParagraph] for its first. */
private data class Piece(
    val text: String,
    val opensParagraph: Boolean,
)

/** So that no item of the list is long to lay out: some licence texts run to hundreds of lines. */
private const val PIECE_LINES = 40

private fun piecesOf(text: String): List<Piece> =
    text.split("\n\n").flatMap { paragraph ->
        paragraph
            .lines()
            .chunked(PIECE_LINES)
            .map { it.joinToString("\n") }
            .filter { it.isNotBlank() }
            .mapIndexed { index, piece -> Piece(piece, index == 0) }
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
                    // A piece at a time, so that the list lays out only what shows of the long text.
                    Notices.Loaded(piecesOf(text))
                } catch (ignored: IOException) {
                    Notices.Unavailable
                }
            }
    }
    val gap = Modifier.padding(top = 16.dp)
    LazyColumn(modifier.testTag(ABOUT_LIST), contentPadding = PaddingValues(24.dp)) {
        item {
            Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
                Text(stringResource(R.string.about_title), style = MaterialTheme.typography.headlineSmall)
                Text(stringResource(R.string.home_version, BuildConfig.VERSION_NAME), style = MaterialTheme.typography.bodyLarge)
                WideButton(R.string.back, onBack, primary = false)
                Text(stringResource(R.string.about_licences), style = MaterialTheme.typography.titleMedium)
                Text(stringResource(R.string.about_licences_hint), style = MaterialTheme.typography.bodyMedium)
            }
        }
        when (val state = notices) {
            Notices.Loading -> item { CircularProgressIndicator(gap) }
            Notices.Unavailable -> item { Text(stringResource(R.string.about_licences_unavailable), gap) }
            is Notices.Loaded ->
                items(state.pieces) { piece ->
                    val spacing = if (piece.opensParagraph) gap else Modifier
                    // The rule between two libraries, too wide for a phone in characters.
                    if (piece.text.all { it == '=' }) {
                        HorizontalDivider(spacing)
                    } else {
                        Text(piece.text, spacing, style = MaterialTheme.typography.bodySmall, fontFamily = FontFamily.Monospace)
                    }
                }
        }
    }
}
