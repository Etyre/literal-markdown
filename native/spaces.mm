// Which desktop (Space) a window is on, carried from one launch to the next.
//
// macOS has no public call to ask which desktop a window is on or to put it on one. What it
// has is window restoration: a window can write its "restorable state" into an archive, and a
// new window given that archive back before it is first shown goes to the same desktop. The
// archive is opaque; nothing here reads it. Chrome does the same (Chromium change 1808708,
// "macOS: Restore window state and spaces").
//
//   encode(handle)          -> Buffer, or null if the window had nothing to give
//   restore(handle, buffer) -> true if the archive was handed to the window
//   enable()                registers NSWindowRestoresWorkspaceAtLaunch, which is what makes
//                           AppKit restore the desktop on macOS 14 and earlier
//   onActiveSpace(handle)   -> whether the window is on the desktop now showing
// `handle` is BrowserWindow.getNativeWindowHandle(): a Buffer holding an NSView pointer.
//
// Built by native/build.sh into native/spaces.node; main.js loads it and carries on without
// desktops if it is missing. Built with SPACES_DEBUG it also exposes private calls that the
// experiment in test/ uses to see and move a window's desktop; the app's copy has none.

#import <AppKit/AppKit.h>
#include <node_api.h>
#include <dlfcn.h>

// The archive must not try to contain the window itself or its views (as the first
// responder, say): they cannot be archived, and the attempt throws.
@interface LMArchiveFilter : NSObject <NSKeyedArchiverDelegate>
@end
@implementation LMArchiveFilter
- (id)archiver:(NSKeyedArchiver *)archiver willEncodeObject:(id)object {
  if ([object isKindOfClass:[NSWindow class]] || [object isKindOfClass:[NSView class]]) return nil;
  if (![object conformsToProtocol:@protocol(NSSecureCoding)]) return nil;   // restoring asserts on an archive that is not secure-coded
  return object;
}
@end

// Since macOS 15 the NSWindowRestoresWorkspaceAtLaunch setting no longer makes AppKit put a
// restored window on its desktop (Apple feedback FB15644170, unfixed in macOS 26): the window
// takes everything else from the archive and stays on the current desktop. AppKit asks the
// unarchiver for its restoration options through this private method, and a plain options
// object means "restore the desktop too". The one private call in the app's build; if a
// future macOS drops it, windows open on the current desktop as before. The workaround is
// from the MIT-licensed electron-osx-spaces by Toru Nayuki.
@interface LMUnarchiver : NSKeyedUnarchiver
@end
@implementation LMUnarchiver
- (id)_windowRestorationOptions {
  Class options = NSClassFromString(@"NSWindowRestorationOptions");
  return options ? [[options alloc] init] : nil;
}
@end

static NSWindow *windowOf(napi_env env, napi_value value) {
  void *data = nullptr; size_t length = 0;
  if (napi_get_buffer_info(env, value, &data, &length) != napi_ok || length < sizeof(void *)) return nil;
  NSView *view = (__bridge NSView *)(*(void **)data);
  return [view isKindOfClass:[NSView class]] ? view.window : nil;
}
static napi_value boolean(napi_env env, bool b) { napi_value v; napi_get_boolean(env, b, &v); return v; }
static napi_value null(napi_env env) { napi_value v; napi_get_null(env, &v); return v; }

static napi_value Encode(napi_env env, napi_callback_info info) {
  size_t argc = 1; napi_value argv[1];
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  NSWindow *window = argc ? windowOf(env, argv[0]) : nil;
  if (!window) return null(env);
  @try {
    NSKeyedArchiver *archiver = [[NSKeyedArchiver alloc] initRequiringSecureCoding:YES];
    // The archiver does not retain its delegate, and ARC may otherwise release this early.
    __attribute__((objc_precise_lifetime)) LMArchiveFilter *filter = [LMArchiveFilter new];
    archiver.delegate = filter;
    [window encodeRestorableStateWithCoder:archiver];
    [archiver finishEncoding];
    NSData *data = archiver.encodedData;
    napi_value out; void *copy = nullptr;
    if (napi_create_buffer_copy(env, data.length, data.bytes, &copy, &out) != napi_ok) return null(env);
    return out;
  } @catch (NSException *e) {
    NSLog(@"literal spaces: encode failed: %@", e);
    return null(env);
  }
}

static napi_value Restore(napi_env env, napi_callback_info info) {
  size_t argc = 2; napi_value argv[2];
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  if (argc < 2) return boolean(env, false);
  NSWindow *window = windowOf(env, argv[0]);
  void *bytes = nullptr; size_t length = 0;
  if (!window || napi_get_buffer_info(env, argv[1], &bytes, &length) != napi_ok || !length) return boolean(env, false);
  @try {
    NSError *error = nil;
    NSData *archive = [NSData dataWithBytes:bytes length:length];
    // Checked before the window sees it. A window's identifier that is not a string makes
    // restoreStateWithCoder: throw, which is caught, but AppKit has by then remembered the
    // bad value, and the next window the app creates throws the same thing from inside its
    // constructor, where nothing catches it: the app dies, at this launch and every later one.
    NSKeyedUnarchiver *probe = [[NSKeyedUnarchiver alloc] initForReadingFromData:archive error:&error];
    if (!probe) { NSLog(@"literal spaces: unreadable archive: %@", error); return boolean(env, false); }
    for (NSString *key in @[ @"NSWindowManagementPersistentIdentifier", @"NSWindowWorkspaceID" ]) {
      // The class is checked here: asked for a string, the unarchiver hands back plain data as it is.
      if ([probe containsValueForKey:key] && ![[probe decodeObjectOfClasses:[NSSet setWithArray:@[ NSString.class, NSData.class, NSNumber.class, NSNull.class ]] forKey:key] isKindOfClass:NSString.class]) {
        NSLog(@"literal spaces: archive refused, %@ is not a string", key);
        return boolean(env, false);
      }
    }
    [probe finishDecoding];
    NSKeyedUnarchiver *unarchiver = [[LMUnarchiver alloc] initForReadingFromData:archive error:&error];
    if (!unarchiver) { NSLog(@"literal spaces: unreadable archive: %@", error); return boolean(env, false); }
    [window restoreStateWithCoder:unarchiver];
    [unarchiver finishDecoding];
    return boolean(env, true);
  } @catch (NSException *e) {
    NSLog(@"literal spaces: restore failed: %@", e);
    return boolean(env, false);
  }
}

static napi_value Enable(napi_env env, napi_callback_info info) {
  [NSUserDefaults.standardUserDefaults registerDefaults:@{ @"NSWindowRestoresWorkspaceAtLaunch": @YES }];
  return boolean(env, true);
}

static napi_value OnActiveSpace(napi_env env, napi_callback_info info) {
  size_t argc = 1; napi_value argv[1];
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  NSWindow *window = argc ? windowOf(env, argv[0]) : nil;
  return boolean(env, window ? window.isOnActiveSpace : true);
}

#ifdef SPACES_DEBUG
// Private window-server calls, for the experiment only: read which desktops exist and which
// one a window is on, and move a window, so a test can check the public route above.
static void *sym(const char *cgs, const char *sls) {
  static void *skylight = dlopen("/System/Library/PrivateFrameworks/SkyLight.framework/SkyLight", RTLD_LAZY);
  (void)skylight;
  void *p = dlsym(RTLD_DEFAULT, sls);
  return p ? p : dlsym(RTLD_DEFAULT, cgs);
}
static int connection() { auto f = (int (*)(void))sym("CGSMainConnectionID", "SLSMainConnectionID"); return f ? f() : 0; }
static napi_value number(napi_env env, double d) { napi_value v; napi_create_double(env, d, &v); return v; }

static napi_value WindowSpaces(napi_env env, napi_callback_info info) {
  size_t argc = 1; napi_value argv[1];
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  NSWindow *window = argc ? windowOf(env, argv[0]) : nil;
  napi_value out; napi_create_array(env, &out);
  auto f = (CFArrayRef (*)(int, int, CFArrayRef))sym("CGSCopySpacesForWindows", "SLSCopySpacesForWindows");
  if (!window || !f) return out;
  NSArray *spaces = CFBridgingRelease(f(connection(), 7, (__bridge CFArrayRef)@[ @(window.windowNumber) ]));
  uint32_t i = 0;
  for (NSNumber *n in spaces) napi_set_element(env, out, i++, number(env, n.doubleValue));
  return out;
}
// Every ordinary desktop, in Mission Control order, as { id, display, current }.
static napi_value AllSpaces(napi_env env, napi_callback_info info) {
  napi_value out; napi_create_array(env, &out);
  auto f = (CFArrayRef (*)(int))sym("CGSCopyManagedDisplaySpaces", "SLSCopyManagedDisplaySpaces");
  if (!f) return out;
  NSArray *displays = CFBridgingRelease(f(connection()));
  uint32_t i = 0;
  for (NSDictionary *d in displays) {
    NSNumber *current = d[@"Current Space"][@"id64"];
    for (NSDictionary *s in d[@"Spaces"]) {
      if ([s[@"type"] intValue] != 0) continue;   // 0 is a desktop; a full-screen app's space is 4
      napi_value o; napi_create_object(env, &o);
      napi_set_named_property(env, o, "id", number(env, [s[@"id64"] doubleValue]));
      napi_value name; napi_create_string_utf8(env, [d[@"Display Identifier"] UTF8String] ?: "", NAPI_AUTO_LENGTH, &name);
      napi_set_named_property(env, o, "display", name);
      napi_set_named_property(env, o, "current", boolean(env, [s[@"id64"] isEqual:current]));
      napi_set_element(env, out, i++, o);
    }
  }
  return out;
}
static napi_value MoveToSpace(napi_env env, napi_callback_info info) {
  size_t argc = 2; napi_value argv[2];
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  NSWindow *window = argc > 1 ? windowOf(env, argv[0]) : nil;
  double space = 0; if (argc > 1) napi_get_value_double(env, argv[1], &space);
  auto f = (void (*)(int, CFArrayRef, uint64_t))sym("CGSMoveWindowsToManagedSpace", "SLSMoveWindowsToManagedSpace");
  if (!window || !f || !space) return boolean(env, false);
  f(connection(), (__bridge CFArrayRef)@[ @(window.windowNumber) ], (uint64_t)space);
  return boolean(env, true);
}
#endif

static napi_value Init(napi_env env, napi_value exports) {
  napi_property_descriptor props[] = {
    { "encode", nullptr, Encode, nullptr, nullptr, nullptr, napi_default, nullptr },
    { "restore", nullptr, Restore, nullptr, nullptr, nullptr, napi_default, nullptr },
    { "enable", nullptr, Enable, nullptr, nullptr, nullptr, napi_default, nullptr },
    { "onActiveSpace", nullptr, OnActiveSpace, nullptr, nullptr, nullptr, napi_default, nullptr },
#ifdef SPACES_DEBUG
    { "windowSpaces", nullptr, WindowSpaces, nullptr, nullptr, nullptr, napi_default, nullptr },
    { "allSpaces", nullptr, AllSpaces, nullptr, nullptr, nullptr, napi_default, nullptr },
    { "moveToSpace", nullptr, MoveToSpace, nullptr, nullptr, nullptr, napi_default, nullptr },
#endif
  };
  napi_define_properties(env, exports, sizeof(props) / sizeof(props[0]), props);
  return exports;
}
NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)
