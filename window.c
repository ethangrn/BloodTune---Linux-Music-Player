// Lets the window be dragged by its background on Wayland. Many desktops there
// give it no title bar, and Blood's window library has no "start a move" call, so
// this watches the library set its window up and asks the desktop itself.
// On X11 the window manager's own title bar does the job, and nothing here runs.
#define _GNU_SOURCE
#include <dlfcn.h>
#include <stdint.h>
#include <string.h>
#include <wayland-client.h>

enum { TOPLEVEL_MOVE = 5, LEFT_BUTTON = 0x110 };

static struct wl_proxy *toplevel;
static struct wl_seat *seat;
static struct wl_pointer *pointer;
static struct wl_pointer_listener theirs, ours;
static void *their_data;
static uint32_t press; // the serial of the button being held, 0 for none
static double sideways; // how far two fingers have gone across since last asked

static void on_button(void *data, struct wl_pointer *p, uint32_t serial, uint32_t time, uint32_t button, uint32_t state) {
    if (button == LEFT_BUTTON) press = state == WL_POINTER_BUTTON_STATE_PRESSED ? serial : 0;
    theirs.button(data, p, serial, time, button, state);
}

// The library drops sideways scrolling. It is kept here instead, and a step down
// too small to see is passed on, so that the app hears there is something to fetch.
static void on_axis(void *data, struct wl_pointer *p, uint32_t time, uint32_t axis, wl_fixed_t value) {
    if (axis == WL_POINTER_AXIS_HORIZONTAL_SCROLL) {
        sideways += wl_fixed_to_double(value);
        axis = WL_POINTER_AXIS_VERTICAL_SCROLL;
        value = 1;
    }
    theirs.axis(data, p, time, axis, value);
}

float bloodtune_sideways(void) {
    float across = (float)sideways;
    sideways = 0;
    return across;
}

// Stands in front of libwayland's function of the same name, and passes it on.
int wl_proxy_add_listener(struct wl_proxy *proxy, void (**table)(void), void *data) {
    static int (*real)(struct wl_proxy *, void (**)(void), void *);
    if (!real) real = (int (*)(struct wl_proxy *, void (**)(void), void *))dlsym(RTLD_NEXT, "wl_proxy_add_listener");
    if (!real) return -1;
    const char *kind = wl_proxy_get_class(proxy);
    if (!strcmp(kind, "xdg_toplevel")) toplevel = proxy;
    if (!strcmp(kind, "wl_seat")) seat = (struct wl_seat *)proxy;
    if (!strcmp(kind, "wl_pointer")) {
        pointer = (struct wl_pointer *)proxy;
        memcpy(&theirs, table, sizeof theirs);
        ours = theirs;
        ours.button = on_button;
        ours.axis = on_axis;
        their_data = data;
        press = 0;
        table = (void (**)(void)) &ours;
    }
    return real(proxy, table, data);
}

// Hands the window to the desktop to move until the button is let go. Returns 1
// if it was asked, once per press.
int32_t bloodtune_move(void) {
    if (!toplevel || !seat || !pointer || !press) return 0;
    uint32_t serial = press;
    press = 0;
    wl_proxy_marshal_flags(toplevel, TOPLEVEL_MOVE, NULL, wl_proxy_get_version(toplevel), 0, seat, serial);
    // The desktop keeps the release to itself, so the library is told here.
    theirs.button(their_data, pointer, serial, 0, LEFT_BUTTON, WL_POINTER_BUTTON_STATE_RELEASED);
    return 1;
}
