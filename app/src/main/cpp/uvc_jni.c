// Bridge between UsbCamera.kt and libuvc: the app opens the camera with UsbManager (Android's permission model) and
// passes its file descriptor here; libuvc negotiates the mode, reads the stream (bulk or isochronous) and assembles
// MJPEG frames, which go back to Kotlin as byte arrays (NativeUvc.Sink.onFrame), on libuvc's callback thread.

#include <jni.h>
#include <pthread.h>
#include <stdint.h>
#include <stdlib.h>
#include <android/log.h>
#include <libusb.h>
#include <libuvc/libuvc.h>

#define LOGW(...) __android_log_print(ANDROID_LOG_WARN, "DeskCamera", __VA_ARGS__)

typedef struct {
    JavaVM *vm;
    jobject sink;
    jmethodID on_frame;
    libusb_context *usb;
    uvc_context_t *uvc;
    uvc_device_handle_t *devh;
    pthread_t pump_thread;
    int pumping;
    int streaming;
    volatile int pump_running;
    volatile int deliver;
} camera;

static JavaVM *vm_for_detach;
static pthread_key_t detach_key;
static pthread_once_t detach_once = PTHREAD_ONCE_INIT;

static void detach_thread(void *unused) { if (vm_for_detach) (*vm_for_detach)->DetachCurrentThread(vm_for_detach); }
static void make_detach_key(void) { pthread_key_create(&detach_key, detach_thread); }

/** The JNIEnv of this thread, attaching it once; it is detached when the thread (libuvc's) ends. */
static JNIEnv *thread_env(JavaVM *vm) {
    JNIEnv *env = NULL;
    if ((*vm)->GetEnv(vm, (void **) &env, JNI_VERSION_1_6) == JNI_OK) return env;
    if ((*vm)->AttachCurrentThread(vm, &env, NULL) != JNI_OK) return NULL;
    pthread_once(&detach_once, make_detach_key);
    pthread_setspecific(detach_key, env);
    return env;
}

static void on_frame(uvc_frame_t *frame, void *user) {
    camera *c = user;
    if (!c->deliver || frame->data_bytes < 4) return;
    JNIEnv *env = thread_env(c->vm);
    if (!env) return;
    jbyteArray bytes = (*env)->NewByteArray(env, (jsize) frame->data_bytes);
    if (!bytes) { (*env)->ExceptionClear(env); return; }
    (*env)->SetByteArrayRegion(env, bytes, 0, (jsize) frame->data_bytes, frame->data);
    (*env)->CallVoidMethod(env, c->sink, c->on_frame, bytes);
    if ((*env)->ExceptionCheck(env)) (*env)->ExceptionClear(env);
    (*env)->DeleteLocalRef(env, bytes);
}

/** libusb's event loop: libuvc only runs one itself for a libusb context it made. */
static void *pump(void *arg) {
    camera *c = arg;
    while (c->pump_running) {
        struct timeval tv = {0, 100000};
        libusb_handle_events_timeout_completed(c->usb, &tv, NULL);
    }
    return NULL;
}

static void release(JNIEnv *env, camera *c) {
    c->deliver = 0;
    if (c->streaming) uvc_stop_streaming(c->devh); // waits for the transfers to finish: needs the pump running
    if (c->devh) uvc_close(c->devh);               // the file descriptor stays open: UsbDeviceConnection owns it
    if (c->pumping) {
        c->pump_running = 0;
        libusb_interrupt_event_handler(c->usb);
        pthread_join(c->pump_thread, NULL);
    }
    if (c->uvc) uvc_exit(c->uvc);
    if (c->usb) libusb_exit(c->usb);
    if (c->sink) (*env)->DeleteGlobalRef(env, c->sink);
    free(c);
}

/**
 * Starts streaming [width]×[height] MJPEG at [fps] from the camera open on [fd]. Returns a handle for stop(), or 0
 * with error[0] = the libusb/libuvc error code and error[1] = the step that failed (1 libusb_init, 2 uvc_init,
 * 3 uvc_wrap, 4 no such mode, 5 start streaming).
 */
JNIEXPORT jlong JNICALL
Java_cn_littlebear_tutor_homework_NativeUvc_start(JNIEnv *env, jclass cls, jint fd, jint width, jint height, jint fps,
                                                 jobject sink, jintArray error) {
    camera *c = calloc(1, sizeof(camera));
    if (!c) return 0;
    (*env)->GetJavaVM(env, &c->vm);
    vm_for_detach = c->vm;
    c->sink = (*env)->NewGlobalRef(env, sink);
    c->on_frame = (*env)->GetMethodID(env, (*env)->GetObjectClass(env, sink), "onFrame", "([B)V");
    int step, r;
    // Android apps can't scan /dev/bus/usb; the device comes from UsbManager as a file descriptor.
    libusb_set_option(NULL, LIBUSB_OPTION_NO_DEVICE_DISCOVERY);
    step = 1; r = libusb_init(&c->usb);
    if (r) goto fail;
    step = 2; r = uvc_init(&c->uvc, c->usb);
    if (r) goto fail;
    c->pump_running = 1;
    if (pthread_create(&c->pump_thread, NULL, pump, c) == 0) c->pumping = 1;
    step = 3; r = uvc_wrap(fd, c->uvc, &c->devh);
    if (r) goto fail;
    uvc_stream_ctrl_t ctrl;
    step = 4; r = uvc_get_stream_ctrl_format_size(c->devh, &ctrl, UVC_FRAME_FORMAT_MJPEG, width, height, fps);
    if (r) goto fail;
    c->deliver = 1;
    step = 5; r = uvc_start_streaming(c->devh, &ctrl, on_frame, c, 0);
    if (r) goto fail;
    c->streaming = 1;
    return (jlong) (intptr_t) c;
fail:
    LOGW("libuvc step %d failed: %d %s", step, r, uvc_strerror(r));
    jint out[2] = {r, step};
    (*env)->SetIntArrayRegion(env, error, 0, 2, out);
    release(env, c);
    return 0;
}

JNIEXPORT void JNICALL
Java_cn_littlebear_tutor_homework_NativeUvc_stop(JNIEnv *env, jclass cls, jlong handle) {
    if (handle) release(env, (camera *) (intptr_t) handle);
}

JNIEXPORT jstring JNICALL
Java_cn_littlebear_tutor_homework_NativeUvc_errorName(JNIEnv *env, jclass cls, jint code) {
    return (*env)->NewStringUTF(env, uvc_strerror(code));
}
