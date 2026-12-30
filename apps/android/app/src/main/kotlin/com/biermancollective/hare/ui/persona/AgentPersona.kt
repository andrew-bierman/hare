package com.biermancollective.hare.ui.persona

import android.content.Context
import android.provider.Settings
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.biermancollective.hare.core.PersonaColor
import com.biermancollective.hare.core.PersonaShape
import com.biermancollective.hare.core.PersonaState
import com.biermancollective.hare.core.PersonaTemperament
import com.biermancollective.hare.core.resolvePersona

private fun personaBodyColor(color: PersonaColor): Color = when (color) {
    PersonaColor.GRAPHITE -> Color(0xFF475569)
    PersonaColor.INDIGO -> Color(0xFF4F46E5)
    PersonaColor.TEAL -> Color(0xFF0D9488)
    PersonaColor.GREEN -> Color(0xFF16A34A)
    PersonaColor.AMBER -> Color(0xFFD97706)
    PersonaColor.ROSE -> Color(0xFFE11D48)
}

private fun isReducedMotionEnabled(context: Context): Boolean =
    try {
        Settings.Global.getFloat(
            context.contentResolver,
            Settings.Global.ANIMATOR_DURATION_SCALE,
            1f,
        ) == 0f
    } catch (_: Exception) {
        false
    }

@Composable
fun AgentPersona(
    agentId: String,
    state: PersonaState,
    size: Dp = 40.dp,
    modifier: Modifier = Modifier,
    contentDescriptionText: String? = null,
) {
    val look = remember(agentId) { resolvePersona(agentId) }
    val bodyColor = personaBodyColor(look.color)
    val context = LocalContext.current
    val reducedMotion = remember(context) { isReducedMotionEnabled(context) }
    val shouldAnimate = !reducedMotion && (
        state == PersonaState.THINKING ||
            state == PersonaState.SPEAKING ||
            state == PersonaState.LISTENING ||
            state == PersonaState.TOOL
        )

    val phase = if (shouldAnimate) {
        val transition = rememberInfiniteTransition(label = "persona")
        val anim by transition.animateFloat(
            initialValue = 0f,
            targetValue = 1f,
            animationSpec = infiniteRepeatable(
                animation = tween(durationMillis = 1200, easing = FastOutSlowInEasing),
                repeatMode = RepeatMode.Reverse,
            ),
            label = "phase",
        )
        anim
    } else {
        0f
    }

    val descModifier = if (contentDescriptionText != null) {
        modifier.semantics { contentDescription = contentDescriptionText }
    } else {
        modifier
    }

    Canvas(modifier = descModifier.size(size)) {
        val s = this.size.minDimension / 100f
        val bobY = if (shouldAnimate) -2.5f * phase * s else 0f

        drawBody(look.shape, bodyColor, s, bobY)
        drawSheen(s, bobY)
        drawFace(state, look.temperament, s, bobY, phase)
        drawStateMark(state, s, phase)
    }
}

private fun DrawScope.drawBody(shape: PersonaShape, color: Color, s: Float, bobY: Float) {
    val path = Path()
    when (shape) {
        PersonaShape.ORB -> {
            drawCircle(color = color, radius = 40f * s, center = Offset(50f * s, 50f * s + bobY))
            return
        }
        PersonaShape.PEBBLE -> {
            path.moveTo(52f * s, 12f * s + bobY)
            path.cubicTo(79f * s, 12f * s + bobY, 92f * s, 26f * s + bobY, 92f * s, 49f * s + bobY)
            path.cubicTo(92f * s, 72f * s + bobY, 79f * s, 88f * s + bobY, 50f * s, 88f * s + bobY)
            path.cubicTo(21f * s, 88f * s + bobY, 9f * s, 74f * s + bobY, 9f * s, 52f * s + bobY)
            path.cubicTo(9f * s, 30f * s + bobY, 25f * s, 12f * s + bobY, 52f * s, 12f * s + bobY)
            path.close()
        }
        PersonaShape.GHOST -> {
            path.moveTo(50f * s, 10f * s + bobY)
            path.cubicTo(72f * s, 10f * s + bobY, 86f * s, 27f * s + bobY, 86f * s, 50f * s + bobY)
            path.lineTo(86f * s, 84f * s + bobY)
            path.quadraticTo(82f * s, 90f * s + bobY, 76f * s, 84f * s + bobY)
            path.lineTo(68f * s, 79f * s + bobY)
            path.lineTo(59f * s, 86f * s + bobY)
            path.lineTo(50f * s, 79f * s + bobY)
            path.lineTo(41f * s, 86f * s + bobY)
            path.lineTo(32f * s, 79f * s + bobY)
            path.lineTo(24f * s, 84f * s + bobY)
            path.quadraticTo(18f * s, 90f * s + bobY, 14f * s, 84f * s + bobY)
            path.lineTo(14f * s, 50f * s + bobY)
            path.cubicTo(14f * s, 27f * s + bobY, 28f * s, 10f * s + bobY, 50f * s, 10f * s + bobY)
            path.close()
        }
        PersonaShape.BOT -> {
            drawLine(
                color = color,
                start = Offset(50f * s, 18f * s + bobY),
                end = Offset(50f * s, 7f * s + bobY),
                strokeWidth = 4f * s,
                cap = StrokeCap.Round,
            )
            drawCircle(color = color, radius = 3.5f * s, center = Offset(50f * s, 6f * s + bobY))
            drawRoundRect(
                color = color,
                topLeft = Offset(10f * s, 18f * s + bobY),
                size = Size(80f * s, 70f * s),
                cornerRadius = CornerRadius(22f * s, 22f * s),
            )
            return
        }
    }
    drawPath(path = path, color = color)
}

private fun DrawScope.drawSheen(s: Float, bobY: Float) {
    drawOval(
        color = Color.White.copy(alpha = 0.22f),
        topLeft = Offset(23f * s, 22f * s + bobY),
        size = Size(26f * s, 14f * s),
    )
}

private fun DrawScope.drawFace(
    state: PersonaState,
    temperament: PersonaTemperament,
    s: Float,
    bobY: Float,
    phase: Float,
) {
    val ink = Color.White
    val stroke = Stroke(width = 3.4f * s, cap = StrokeCap.Round)

    if (state != PersonaState.ERROR) {
        val cheek = Color.White.copy(alpha = 0.28f)
        drawLine(cheek, Offset(23f * s, 61f * s + bobY), Offset(30f * s, 61f * s + bobY), strokeWidth = 3f * s, cap = StrokeCap.Round)
        drawLine(cheek, Offset(70f * s, 61f * s + bobY), Offset(77f * s, 61f * s + bobY), strokeWidth = 3f * s, cap = StrokeCap.Round)
    }

    when (state) {
        PersonaState.ASLEEP -> {
            val eyePath = Path().apply {
                moveTo(32f * s, 48f * s + bobY)
                quadraticTo(38f * s, 53f * s + bobY, 44f * s, 48f * s + bobY)
                moveTo(56f * s, 48f * s + bobY)
                quadraticTo(62f * s, 53f * s + bobY, 68f * s, 48f * s + bobY)
            }
            drawPath(eyePath, color = ink, style = stroke)
        }
        PersonaState.ERROR -> {
            val xPath = Path().apply {
                moveTo(33f * s, 43f * s + bobY); lineTo(43f * s, 53f * s + bobY)
                moveTo(43f * s, 43f * s + bobY); lineTo(33f * s, 53f * s + bobY)
                moveTo(57f * s, 43f * s + bobY); lineTo(67f * s, 53f * s + bobY)
                moveTo(67f * s, 43f * s + bobY); lineTo(57f * s, 53f * s + bobY)
            }
            drawPath(xPath, color = ink, style = stroke)
        }
        else -> {
            val (w, h, r) = when (temperament) {
                PersonaTemperament.CALM -> Triple(9f, 11f, 4.5f)
                PersonaTemperament.CHEERFUL -> Triple(10f, 15f, 5f)
                PersonaTemperament.FOCUSED -> Triple(12f, 6f, 3f)
            }
            for (cx in listOf(38f, 62f)) {
                drawRoundRect(
                    color = ink,
                    topLeft = Offset((cx - w / 2f) * s, (48f - h / 2f) * s + bobY),
                    size = Size(w * s, h * s),
                    cornerRadius = CornerRadius(r * s, r * s),
                )
            }
        }
    }

    when (state) {
        PersonaState.SPEAKING -> {
            val ry = (4.5f + 3f * phase) * s
            drawOval(
                color = ink,
                topLeft = Offset(43f * s, 67f * s + bobY - ry),
                size = Size(14f * s, ry * 2f),
            )
        }
        PersonaState.APPROVAL, PersonaState.LISTENING -> {
            drawCircle(color = ink, radius = 3.5f * s, center = Offset(50f * s, 67f * s + bobY))
        }
        PersonaState.ERROR -> {
            val mouth = Path().apply {
                moveTo(41f * s, 70f * s + bobY)
                quadraticTo(50f * s, 62f * s + bobY, 59f * s, 70f * s + bobY)
            }
            drawPath(mouth, color = ink, style = stroke)
        }
        PersonaState.THINKING, PersonaState.TOOL, PersonaState.ASLEEP -> {
            drawLine(ink, Offset(45f * s, 68f * s + bobY), Offset(55f * s, 68f * s + bobY), strokeWidth = 3.4f * s, cap = StrokeCap.Round)
        }
        PersonaState.IDLE -> {
            val mouth = Path().apply {
                when (temperament) {
                    PersonaTemperament.CALM -> {
                        moveTo(43f * s, 66f * s + bobY)
                        quadraticTo(50f * s, 70f * s + bobY, 57f * s, 66f * s + bobY)
                    }
                    PersonaTemperament.CHEERFUL -> {
                        moveTo(39f * s, 63f * s + bobY)
                        quadraticTo(50f * s, 75f * s + bobY, 61f * s, 63f * s + bobY)
                    }
                    PersonaTemperament.FOCUSED -> {
                        moveTo(44f * s, 67f * s + bobY)
                        lineTo(56f * s, 67f * s + bobY)
                    }
                }
            }
            drawPath(mouth, color = ink, style = stroke)
        }
    }
}

private fun DrawScope.drawStateMark(state: PersonaState, s: Float, phase: Float) {
    val badgeBg = when (state) {
        PersonaState.TOOL -> Color(0xFF0F766E)
        PersonaState.APPROVAL -> Color(0xFFD97706)
        PersonaState.ERROR -> Color(0xFFDC2626)
        PersonaState.ASLEEP -> Color(0xFF64748B)
        else -> null
    }
    when (state) {
        PersonaState.LISTENING -> {
            val alpha = 0.5f + 0.5f * phase
            val waveColor = Color(0xFF4F46E5).copy(alpha = alpha)
            val waveStroke = Stroke(width = 3f * s, cap = StrokeCap.Round)
            val path = Path().apply {
                moveTo(5f * s, 38f * s); quadraticTo(-2f * s, 50f * s, 5f * s, 62f * s)
                moveTo(95f * s, 38f * s); quadraticTo(102f * s, 50f * s, 95f * s, 62f * s)
            }
            drawPath(path, color = waveColor, style = waveStroke)
        }
        PersonaState.THINKING -> {
            val alpha = 0.45f + 0.55f * phase
            drawCircle(Color(0xFF6366F1).copy(alpha = alpha), radius = 4f * s, center = Offset(78f * s, 18f * s))
            drawCircle(Color(0xFF6366F1).copy(alpha = alpha), radius = 5.5f * s, center = Offset(89f * s, 9f * s))
        }
        PersonaState.ASLEEP -> {
            drawCircle(badgeBg!!, radius = 14f * s, center = Offset(82f * s, 18f * s))
            drawCircle(Color.White, radius = 6f * s, center = Offset(81f * s, 18f * s))
            drawCircle(badgeBg, radius = 5f * s, center = Offset(84f * s, 16f * s))
        }
        PersonaState.TOOL, PersonaState.APPROVAL, PersonaState.ERROR -> {
            drawCircle(Color.White, radius = 18f * s, center = Offset(82f * s, 80f * s))
            drawCircle(badgeBg!!, radius = 15f * s, center = Offset(82f * s, 80f * s))
            drawCircle(Color.White, radius = 4.5f * s, center = Offset(82f * s, 80f * s))
        }
        else -> Unit
    }
}
