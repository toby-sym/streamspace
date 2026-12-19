package media.conduit.mobile.foundation

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.sp

private fun streamspaceColors(amoledBlack: Boolean) = darkColorScheme(
    primary = Color(0xFF38BDF8),
    onPrimary = Color(0xFF07111E),
    primaryContainer = Color(0xFF12314A),
    onPrimaryContainer = Color(0xFFBAE6FD),
    secondary = Color(0xFF818CF8),
    onSecondary = Color(0xFF18181B),
    secondaryContainer = Color(0xFF242653),
    onSecondaryContainer = Color(0xFFC7D2FE),
    tertiary = Color(0xFFFBBF24),
    onTertiary = Color(0xFF18181B),
    tertiaryContainer = Color(0xFF451A03),
    onTertiaryContainer = Color(0xFFFED7AA),
    background = if (amoledBlack) Color.Black else Color(0xFF09090B),
    onBackground = Color(0xFFF4F4F5),
    surface = if (amoledBlack) Color.Black else Color(0xFF09090B),
    onSurface = Color(0xFFF4F4F5),
    surfaceVariant = Color(0xFF27272A),
    onSurfaceVariant = Color(0xFFA1A1AA),
    surfaceContainerLowest = Color(0xFF050506),
    surfaceContainerLow = Color(0xFF111113),
    // On pure black, the default container blooms; AMOLED uses a slightly darker one.
    surfaceContainer = if (amoledBlack) Color(0xFF121214) else Color(0xFF18181B),
    surfaceContainerHigh = if (amoledBlack) Color(0xFF1A1A1D) else Color(0xFF202023),
    surfaceContainerHighest = if (amoledBlack) Color(0xFF222225) else Color(0xFF27272A),
    outline = Color(0xFF3F3F46),
    // Default dividers use this; keep it zinc instead of Material's purple-gray.
    outlineVariant = Color(0xFF27272A),
    error = Color(0xFFFFB4AB),
)

/** Material defaults with tracking removed from body, title, and label styles for a tighter, less stock look. */
private val streamspaceTypography = Typography().run {
    copy(
        bodyLarge = bodyLarge.copy(letterSpacing = 0.sp),
        bodyMedium = bodyMedium.copy(letterSpacing = 0.sp),
        bodySmall = bodySmall.copy(letterSpacing = 0.sp),
        titleMedium = titleMedium.copy(letterSpacing = 0.sp),
        titleSmall = titleSmall.copy(letterSpacing = 0.sp),
        labelLarge = labelLarge.copy(letterSpacing = 0.sp),
        labelMedium = labelMedium.copy(letterSpacing = 0.sp),
        labelSmall = labelSmall.copy(letterSpacing = 0.sp),
    )
}

@Composable
fun StreamspaceTheme(amoledBlack: Boolean = false, content: @Composable () -> Unit) {
    MaterialTheme(colorScheme = streamspaceColors(amoledBlack), typography = streamspaceTypography, content = content)
}
