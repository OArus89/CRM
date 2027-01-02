package ru.motoservice.crm.ui

import android.annotation.SuppressLint
import android.content.Context
import android.content.res.Configuration
import androidx.annotation.PluralsRes
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import java.util.Locale
import kotlin.math.absoluteValue

/** The last two digits, which are all that decide an integer's Russian plural form. */
private const val PLURAL_DIGITS = 100L

/**
 * The plural [id] that goes with [count], filled with [arguments], by the Russian rules whatever
 * the phone's language. Android picks a form by the phone's rules, so an English phone would show
 * the form for 2, 3 and 4 after 5 too: the app's text is Russian only (architecture §13).
 */
@Composable
fun russianPluralString(
    @PluralsRes id: Int,
    count: Long,
    vararg arguments: Any,
): String {
    val context = LocalContext.current
    val configuration = LocalConfiguration.current
    val russian = remember(context, configuration) { inRussian(context, configuration) }
    return russian.resources.getQuantityString(id, pluralQuantity(count), *arguments)
}

/**
 * [context] with [configuration] in Russian, whose resources pick plural forms by the Russian rules.
 * Lint warns that an app bundle split by language would lack the language: the app ships as an APK,
 * from the workshop's server, with its one locale (architecture §6, §13).
 */
@SuppressLint("AppBundleLocaleChanges")
fun inRussian(
    context: Context,
    configuration: Configuration = context.resources.configuration,
): Context = context.createConfigurationContext(Configuration(configuration).apply { setLocale(Locale.forLanguageTag("ru")) })

/**
 * [count] as Android's plurals take it, a non-negative Int: the form of a larger count, or of a
 * negative one, goes by its last two digits all the same.
 */
fun pluralQuantity(count: Long): Int = if (count in 0..Int.MAX_VALUE) count.toInt() else (count % PLURAL_DIGITS).absoluteValue.toInt()
