# USB desk camera through libuvc (BSD) on libusb (LGPL-2.1, kept as its own shared library), unmodified upstream
# sources: libusb 1.0.30, libuvc 0.0.9. uvc_jni.c hands frames to UsbCamera.kt.
cmake_minimum_required(VERSION 3.22)
project(deskuvc C)

set(USB ${CMAKE_CURRENT_SOURCE_DIR}/libusb)
add_library(usb1.0 SHARED
    ${USB}/libusb/core.c ${USB}/libusb/descriptor.c ${USB}/libusb/hotplug.c ${USB}/libusb/io.c
    ${USB}/libusb/sync.c ${USB}/libusb/strerror.c ${USB}/libusb/os/linux_usbfs.c ${USB}/libusb/os/events_posix.c
    ${USB}/libusb/os/threads_posix.c ${USB}/libusb/os/linux_netlink.c)
target_include_directories(usb1.0 PRIVATE ${USB}/android ${USB}/libusb/os PUBLIC ${USB}/libusb)
target_compile_options(usb1.0 PRIVATE -fvisibility=hidden -pthread)
target_link_libraries(usb1.0 log)

set(UVC ${CMAKE_CURRENT_SOURCE_DIR}/libuvc)
add_library(deskuvc SHARED uvc_jni.c
    ${UVC}/src/ctrl.c ${UVC}/src/ctrl-gen.c ${UVC}/src/device.c ${UVC}/src/diag.c ${UVC}/src/frame.c
    ${UVC}/src/init.c ${UVC}/src/misc.c ${UVC}/src/stream.c)
target_include_directories(deskuvc PRIVATE ${UVC}/include)
target_compile_options(deskuvc PRIVATE -Wno-unused-parameter -Wno-sign-compare)
target_link_libraries(deskuvc usb1.0 log)

# 16 KB pages (Android 15+ devices).
foreach(lib usb1.0 deskuvc)
    target_link_options(${lib} PRIVATE "-Wl,-z,max-page-size=16384")
endforeach()
