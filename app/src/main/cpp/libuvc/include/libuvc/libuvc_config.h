#ifndef LIBUVC_CONFIG_H
#define LIBUVC_CONFIG_H
/* Written by hand for the Android build (libuvc's CMake makes it from libuvc_config.h.in). No libjpeg: the app
 * decodes MJPEG frames itself. */
#define LIBUVC_VERSION_MAJOR 0
#define LIBUVC_VERSION_MINOR 0
#define LIBUVC_VERSION_PATCH 9
#define LIBUVC_VERSION_STR "0.0.9"
#define LIBUVC_VERSION_INT ((0 << 16) | (0 << 8) | (9))
#define LIBUVC_VERSION_GTE(major, minor, patch) (LIBUVC_VERSION_INT >= (((major) << 16) | ((minor) << 8) | (patch)))
#endif
