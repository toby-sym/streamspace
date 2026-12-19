package media.conduit.mobile.foundation

import androidx.compose.foundation.Canvas
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke

/**
 * Streamspace's ring-and-play mark, matching the web app icon.
 */
@Composable
fun StreamspaceMark(modifier: Modifier = Modifier, tile: Boolean = true) {
    Canvas(modifier) {
        val unit = size.minDimension
        val origin = Offset((size.width - unit) / 2f, (size.height - unit) / 2f)
        fun point(x: Float, y: Float) = origin + Offset(unit * x, unit * y)

        if (tile) {
            drawRoundRect(
                color = Color(0xFF0B1220),
                topLeft = origin,
                size = Size(unit, unit),
                cornerRadius = CornerRadius(unit * .219f),
            )
        }
        val stroke = unit * .047f
        val topRing = Path().apply {
            moveTo(point(.20f, .48f).x, point(.20f, .48f).y)
            cubicTo(point(.22f, .20f).x, point(.20f, .20f).y, point(.34f, .17f).x, point(.34f, .17f).y, point(.48f, .20f).x, point(.48f, .20f).y)
            cubicTo(point(.62f, .22f).x, point(.25f, .25f).y, point(.72f, .32f).x, point(.32f, .32f).y, point(.77f, .43f).x, point(.43f, .43f).y)
        }
        val bottomRing = Path().apply {
            moveTo(point(.80f, .52f).x, point(.52f, .52f).y)
            cubicTo(point(.78f, .80f).x, point(.80f, .80f).y, point(.64f, .83f).x, point(.64f, .83f).y, point(.50f, .80f).x, point(.50f, .80f).y)
            cubicTo(point(.36f, .78f).x, point(.75f, .75f).y, point(.28f, .68f).x, point(.68f, .68f).y, point(.23f, .57f).x, point(.57f, .57f).y)
        }
        drawPath(topRing, Color(0xFF38BDF8), style = Stroke(stroke, cap = StrokeCap.Round))
        drawPath(bottomRing, Color(0xFF818CF8), style = Stroke(stroke, cap = StrokeCap.Round))
        drawPath(
            Path().apply {
                moveTo(point(.439f, .387f).x, point(.439f, .387f).y)
                lineTo(point(.627f, .5f).x, point(.627f, .5f).y)
                lineTo(point(.439f, .613f).x, point(.439f, .613f).y)
                close()
            },
            Color(0xFF0B1220),
        )
        drawCircle(Color(0xFFFBBF24), radius = unit * .039f, center = point(.75f, .20f))
        drawCircle(Color(0xFF38BDF8), radius = unit * .031f, center = point(.19f, .78f))
    }
}
