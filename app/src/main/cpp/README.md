# Native USB camera libraries

The USB desk camera is read with [libuvc](https://github.com/libuvc/libuvc) on [libusb](https://github.com/libusb/libusb),
built here with CMake (`CMakeLists.txt`) and called from `UsbCamera.kt` through `uvc_jni.c`.

| Folder | Upstream | License |
|---|---|---|
| `libusb/` | libusb v1.0.30 (`libusb/`, `libusb/os/` Linux + POSIX files, `android/config.h`) | LGPL-2.1, see `libusb/COPYING`; built as its own shared library, `libusb1.0.so` |
| `libuvc/` | libuvc v0.0.9 (`src/` without `frame-mjpeg.c`, `include/`) | BSD-3-Clause, see `libuvc/LICENSE.txt` |

The upstream files are unchanged. `libuvc/include/libuvc/libuvc_config.h` is written by hand (libuvc's own CMake
generates it); it leaves out libjpeg, since the app decodes MJPEG frames itself.

To update, copy the same files from a newer release and rebuild.
