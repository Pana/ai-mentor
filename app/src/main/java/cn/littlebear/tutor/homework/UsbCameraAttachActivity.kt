package cn.littlebear.tutor.homework

import android.app.Activity
import android.os.Bundle

/**
 * Receives USB_DEVICE_ATTACHED for UVC cameras and closes at once. It exists so the system's "open 小熊伴学 for this
 * device" dialog appears: when a parent ticks "默认" there, the app keeps the USB permission for that camera and the
 * desk camera starts on every later plug-in without asking. Kept apart from MainActivity so a plug-in never opens a
 * second copy of the app over the page the child is on.
 */
class UsbCameraAttachActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        finish()
    }
}
