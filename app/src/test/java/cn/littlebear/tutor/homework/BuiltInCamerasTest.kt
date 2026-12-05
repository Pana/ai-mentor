package cn.littlebear.tutor.homework

import org.junit.Assert.assertEquals
import org.junit.Test

class BuiltInCamerasTest {
    private fun turns(sensor: Int, display: Int) = BuiltInCameras.turns(sensor, display).let { it.preview to it.photo }

    @Test fun xiaomiPadLandscape() {
        // Xiaomi Pad 9 Pro on its stand: back camera sensor at 90°, screen at ROTATION_90 (landscape).
        assertEquals(270 to 0, turns(90, 90))
    }

    @Test fun naturalOrientationNeedsOnlyTheSensorTurnForThePhoto() {
        assertEquals(0 to 90, turns(90, 0))
        assertEquals(0 to 0, turns(0, 0))
    }

    @Test fun otherScreenRotations() {
        assertEquals(90 to 180, turns(90, 270))
        assertEquals(180 to 270, turns(90, 180))
        assertEquals(270 to 270, turns(0, 90))
    }
}
