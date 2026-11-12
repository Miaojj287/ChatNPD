#import <AppKit/AppKit.h>
#import <Security/Security.h>
#import <CoreGraphics/CoreGraphics.h>
#include <libproc.h>
#include <sys/sysctl.h>
#include <sys/stat.h>
#include <unistd.h>
#include <errno.h>
#include <stdio.h>
#include <string.h>
#include <stdlib.h>
#include <pwd.h>
#import <ApplicationServices/ApplicationServices.h>
#include <signal.h>
#include <fcntl.h>
#include <time.h>
#include <limits.h>

static NSString *const Requirement = @"anchor apple generic and identifier \"com.google.Chrome\" and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = \"EQHXZ8M8AV\"";

static void Wipe(void *pointer, size_t length) {
  volatile unsigned char *bytes = pointer;
  while (length--) *bytes++ = 0;
}

static void Output(NSDictionary *value) {
  NSData *data = [NSJSONSerialization dataWithJSONObject:value options:0 error:nil];
  if (data) { fwrite(data.bytes, 1, data.length, stdout); fputc('\n', stdout); }
}

static BOOL BSDInfo(pid_t pid, struct proc_bsdinfo *info) {
  memset(info, 0, sizeof(*info));
  return proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, info, sizeof(*info)) == sizeof(*info);
}

static NSDictionary *Identity(pid_t pid) {
  struct proc_bsdinfo info;
  if (!BSDInfo(pid, &info) || info.pbi_uid != getuid()) return nil;
  return @{ @"pid": @(pid), @"startedAtSeconds": @(info.pbi_start_tvsec),
            @"startedAtMicroseconds": @(info.pbi_start_tvusec) };
}

static NSString *ProcessPath(pid_t pid) {
  char bytes[PROC_PIDPATHINFO_MAXSIZE]; memset(bytes, 0, sizeof(bytes));
  if (proc_pidpath(pid, bytes, sizeof(bytes)) <= 0) return nil;
  return [NSString stringWithUTF8String:bytes];
}

static BOOL ASCIIWhitespace(unsigned char byte) {
  return byte == 32 || (byte >= 9 && byte <= 13);
}

// KERN_PROCARGS2 preserves argument boundaries even when a directory has spaces.
// Only argc arguments are examined; the environment tail is never decoded.
static NSString *UserDataRoot(pid_t pid, BOOL *valid) {
  *valid = NO;
  int mib[3] = { CTL_KERN, KERN_PROCARGS2, pid }; size_t size = 0;
  if (sysctl(mib, 3, NULL, &size, NULL, 0) != 0 || size < sizeof(int) + 2 || size > 1048576) return nil;
  size_t allocated = size; char *bytes = calloc(1, allocated);
  if (!bytes) return nil;
  if (sysctl(mib, 3, bytes, &size, NULL, 0) != 0 || size > allocated) { Wipe(bytes, allocated); free(bytes); return nil; }
  int count = 0; memcpy(&count, bytes, sizeof(int));
  if (count < 1 || count > 4096) { Wipe(bytes, allocated); free(bytes); return nil; }
  size_t at = sizeof(int);
  while (at < size && bytes[at] != 0) at++;
  while (at < size && bytes[at] == 0) at++;
  NSString *root = nil; NSUInteger found = 0; BOOL switches = YES, parsed = YES;
  for (int index = 0; index < count; index++) {
    if (at >= size) { parsed = NO; break; }
    size_t end = at; while (end < size && bytes[end] != 0) end++;
    if (end == size) { parsed = NO; break; }
    if (index > 0) {
      size_t first = at, last = end;
      while (first < last && ASCIIWhitespace(bytes[first])) first++;
      while (last > first && ASCIIWhitespace(bytes[last - 1])) last--;
      size_t length = last - first;
      // Chromium POSIX CommandLine trims ASCII whitespace, accepts -- or -,
      // uses '=' for values, and stops treating tokens as switches after '--'.
      if (length == 2 && memcmp(bytes + first, "--", 2) == 0) switches = NO;
      size_t prefix = switches && length > 0 && bytes[first] == '-' ? (length > 1 && bytes[first + 1] == '-' ? 2 : 1) : 0;
      if (prefix && length >= prefix + 13 && memcmp(bytes + first + prefix, "user-data-dir", 13) == 0) {
        if (length == prefix + 13) { found++; parsed = NO; break; }
        if (bytes[first + prefix + 13] == '=') {
          found++; root = [[NSString alloc] initWithBytes:bytes + first + prefix + 14 length:length - prefix - 14 encoding:NSUTF8StringEncoding];
          if (!root) { parsed = NO; break; }
        }
      }
    }
    at = end + 1;
  }
  Wipe(bytes, allocated); free(bytes);
  *valid = parsed && found <= 1 && (!root || [root isAbsolutePath]);
  return root;
}

static BOOL ValidChromeCode(pid_t pid) {
  SecCodeRef code = NULL; SecRequirementRef requirement = NULL;
  NSDictionary *attributes = @{ (__bridge NSString *)kSecGuestAttributePid: @(pid) };
  OSStatus status = SecCodeCopyGuestWithAttributes(NULL, (__bridge CFDictionaryRef)attributes, kSecCSDefaultFlags, &code);
  if (status == errSecSuccess) status = SecRequirementCreateWithString((__bridge CFStringRef)Requirement, kSecCSDefaultFlags, &requirement);
  if (status == errSecSuccess) status = SecCodeCheckValidity(code, kSecCSStrictValidate, requirement);
  if (requirement) CFRelease(requirement); if (code) CFRelease(code);
  return status == errSecSuccess;
}

static BOOL IsDesktopRoot(NSString *selected) {
  struct passwd *user = getpwuid(getuid());
  if (!user || !user->pw_dir) return NO;
  NSString *home = [NSString stringWithUTF8String:user->pw_dir];
  NSString *expected = [home stringByAppendingPathComponent:@"Library/Application Support/Google/Chrome"];
  if (![selected isEqualToString:expected]) return NO;
  NSString *at = selected;
  while (at.length > 1) {
    struct stat info;
    if (lstat(at.fileSystemRepresentation, &info) != 0 || !S_ISDIR(info.st_mode) || S_ISLNK(info.st_mode)) return NO;
    if ([at isEqualToString:selected] && (info.st_uid != getuid() || (info.st_mode & 0002) != 0)) return NO;
    at = at.stringByDeletingLastPathComponent;
  }
  return YES;
}

static BOOL IsSelectedRoot(NSString *root, NSString *selected) {
  // Stable Chrome without an override uses the current system user's fixed
  // desktop root. That root is admitted for inspection only, never actions.
  if (!root) return IsDesktopRoot(selected);
  return [root.stringByStandardizingPath isEqualToString:selected] ||
         [root.stringByResolvingSymlinksInPath isEqualToString:selected];
}

static BOOL OwnedRoot(NSString *selected) {
  if (![selected.lastPathComponent isEqualToString:@"google-chrome"]) return NO;
  NSString *profile = selected.stringByDeletingLastPathComponent;
  NSString *group = profile.stringByDeletingLastPathComponent;
  NSString *home = group.stringByDeletingLastPathComponent;
  NSRegularExpression *uuid = [NSRegularExpression regularExpressionWithPattern:@"^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$" options:0 error:nil];
  NSString *identifier = profile.lastPathComponent;
  if (![group.lastPathComponent isEqualToString:@"browser-profiles"] ||
      (![identifier isEqualToString:@"default"] && [uuid numberOfMatchesInString:identifier options:0 range:NSMakeRange(0, identifier.length)] != 1)) return NO;
  NSString *at = selected;
  while (at.length > 1) {
    struct stat info; errno = 0;
    if (lstat(at.fileSystemRepresentation, &info) == 0) {
      if (!S_ISDIR(info.st_mode) || S_ISLNK(info.st_mode)) return NO;
      if ([at isEqualToString:selected] || [at isEqualToString:profile] || [at isEqualToString:group] || [at isEqualToString:home]) {
        if (info.st_uid != getuid() || (info.st_mode & 0022) != 0) return NO;
      }
    } else if (errno != ENOENT || [at isEqualToString:home]) return NO;
    at = at.stringByDeletingLastPathComponent;
  }
  return YES;
}

// Include main processes before NSWorkspace has registered their first window.
// Inspection never emits another app's PID, root, arguments, or account details.
static NSOrderedSet<NSNumber *> *CandidatePIDs(NSMutableDictionary<NSNumber *, NSRunningApplication *> *applications, BOOL *complete) {
  NSMutableOrderedSet<NSNumber *> *pids = [NSMutableOrderedSet orderedSet];
  for (NSRunningApplication *app in NSWorkspace.sharedWorkspace.runningApplications) {
    if ([app.bundleIdentifier isEqualToString:@"com.google.Chrome"] && !app.terminated) {
      NSNumber *pid = @(app.processIdentifier); [pids addObject:pid]; applications[pid] = app;
    }
  }
  int needed = proc_listpids(PROC_UID_ONLY, getuid(), NULL, 0);
  if (needed <= 0 || needed > 1048576) { *complete = NO; return pids; }
  int capacity = needed + (int)(256 * sizeof(pid_t)); pid_t *buffer = calloc(1, capacity);
  if (!buffer) { *complete = NO; return pids; }
  int used = proc_listpids(PROC_UID_ONLY, getuid(), buffer, capacity);
  if (used <= 0 || used >= capacity || used % sizeof(pid_t) != 0) *complete = NO;
  if (used > 0 && used <= capacity) for (int i = 0; i < used / (int)sizeof(pid_t); i++) if (buffer[i] > 0) [pids addObject:@(buffer[i])];
  Wipe(buffer, capacity); free(buffer); return pids;
}

static BOOL Recheck(pid_t pid, NSDictionary *identity, NSString *selected, NSString *executable) {
  NSDictionary *before = Identity(pid); if (![before isEqualToDictionary:identity]) return NO;
  if (![ProcessPath(pid) isEqualToString:executable]) return NO;
  BOOL valid = NO; NSString *root = UserDataRoot(pid, &valid);
  if (!valid || !IsSelectedRoot(root, selected) || !ValidChromeCode(pid)) return NO;
  return [Identity(pid) isEqualToDictionary:identity];
}

static BOOL SelectedWindowIsFront(pid_t pid) {
  // macOS can name the original Chrome process as the active application
  // while a second profile process owns the actual front window.
  // Only the window owner is inspected; no window title or image is read.
  if (![NSWorkspace.sharedWorkspace.frontmostApplication.bundleIdentifier isEqualToString:@"com.google.Chrome"]) return NO;
  CFArrayRef result = CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements, kCGNullWindowID);
  if (!result) return NO;
  BOOL focused = NO;
  for (NSDictionary *row in (__bridge NSArray *)result) {
    NSNumber *layer = row[(__bridge NSString *)kCGWindowLayer];
    if (layer.intValue != 0) continue;
    NSNumber *owner = row[(__bridge NSString *)kCGWindowOwnerPID];
    focused = owner.intValue == pid;
    break;
  }
  CFRelease(result);
  return focused;
}

static NSUInteger OnScreenWindowCount(pid_t pid, BOOL *observed) {
  *observed = NO;
  CFArrayRef rows = CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements, kCGNullWindowID);
  if (!rows) return 0;
  NSUInteger count = 0;
  for (NSDictionary *row in (__bridge NSArray *)rows) {
    if ([row[(__bridge NSString *)kCGWindowOwnerPID] intValue] == pid && [row[(__bridge NSString *)kCGWindowLayer] intValue] == 0) count++;
  }
  CFRelease(rows); *observed = YES; return count;
}
static NSString *IdentityArgument(NSDictionary *identity) {
  return [NSString stringWithFormat:@"%@:%@:%@", identity[@"pid"], identity[@"startedAtSeconds"], identity[@"startedAtMicroseconds"]];
}

// Read-only native confirmation observation. Never read titles, descriptions,
// values, URL attributes, document contents, or a different PID's AX elements.
static volatile sig_atomic_t CNStopRequested = 0;
static void CNSignal(int signalNumber) { (void)signalNumber; CNStopRequested = 1; }
static double CNNow(void) { struct timespec value; clock_gettime(CLOCK_MONOTONIC, &value); return value.tv_sec + value.tv_nsec / 1000000000.0; }
static BOOL CNExactProcessAlive(pid_t pid, NSDictionary *identity, NSString *executable) {
  return [Identity(pid) isEqualToDictionary:identity] && [ProcessPath(pid) isEqualToString:executable] && [Identity(pid) isEqualToDictionary:identity];
}
static BOOL CNReferenceDestroyed(NSArray *destroyed, AXUIElementRef element) {
  for (id old in destroyed) if (CFEqual((__bridge CFTypeRef)old, element)) return YES;
  return NO;
}
static BOOL CNOptionalMissing(AXError error) { return error == kAXErrorAttributeUnsupported || error == kAXErrorNoValue; }
static BOOL CNElement(id value) { return value && CFGetTypeID((__bridge CFTypeRef)value) == AXUIElementGetTypeID(); }
static BOOL CNKnownRole(NSString *role) {
  static NSSet *roles; if (!roles) roles = [NSSet setWithArray:@[
    @"AXApplication", @"AXWindow", @"AXSheet", @"AXDrawer", @"AXGroup", @"AXSplitGroup", @"AXToolbar", @"AXTabGroup", @"AXRadioGroup",
    @"AXScrollArea", @"AXScrollBar", @"AXSlider", @"AXSplitter", @"AXList", @"AXTable", @"AXOutline", @"AXRow", @"AXColumn",
    @"AXButton", @"AXCheckBox", @"AXRadioButton", @"AXPopUpButton", @"AXComboBox", @"AXTextField", @"AXTextArea", @"AXStaticText",
    @"AXImage", @"AXLink", @"AXMenuBar", @"AXMenuBarItem", @"AXMenu", @"AXMenuItem", @"AXValueIndicator", @"AXColorWell",
    @"AXProgressIndicator", @"AXDisclosureTriangle", @"AXHelpTag", @"AXIncrementor", @"AXBrowser", @"AXLayoutArea", @"AXWebArea"]];
  return [roles containsObject:role];
}
static BOOL CNKnownSubrole(NSString *subrole) {
  static NSSet *roles; if (!roles) roles = [NSSet setWithArray:@[
    @"AXStandardWindow", @"AXDialog", @"AXSystemDialog", @"AXFloatingWindow", @"AXSystemFloatingWindow", @"AXApplicationDialog",
    @"AXApplicationAlertDialog", @"AXApplicationAlert", @"AXApplicationGroup", @"AXCloseButton", @"AXMinimizeButton", @"AXZoomButton",
    @"AXToolbarButton", @"AXFullScreenButton", @"AXSecureTextField", @"AXSearchField", @"AXTableRow", @"AXOutlineRow",
    @"AXDecorative", @"AXIncrementArrow", @"AXDecrementArrow"]];
  return !subrole || subrole.length == 0 || [roles containsObject:subrole];
}
@interface CNScan : NSObject
@property BOOL complete;
@property NSUInteger nodes, webAreas, windowsCount;
@property double deadline;
@property pid_t pid;
@property CFMutableSetRef seen;
@property BOOL ownerFenceFailed;
@property(strong) NSDictionary *identity;
@property(strong) NSString *executable;
@property(strong) NSArray *destroyedElements;
@property(strong) NSMutableSet *issues;
@property(strong) NSMutableArray *shape, *markers, *windows;
- (void)walk:(AXUIElementRef)element depth:(NSUInteger)depth;
@end
@implementation CNScan
- (instancetype)init { if ((self = [super init])) { _complete = YES; _issues = [NSMutableSet set]; _shape = [NSMutableArray array]; _markers = [NSMutableArray array]; _windows = [NSMutableArray array]; _seen = CFSetCreateMutable(NULL, 0, &kCFTypeSetCallBacks); } return self; }
- (void)dealloc { if (_seen) CFRelease(_seen); }
- (void)issue:(NSString *)reason { self.complete = NO; [self.issues addObject:reason]; }
- (BOOL)mayRead:(AXUIElementRef)element {
  if (self.ownerFenceFailed) return NO;
  if (CNStopRequested || CNNow() >= self.deadline) { [self issue:@"read-budget"]; return NO; }
  if (!CNExactProcessAlive(self.pid, self.identity, self.executable)) { self.ownerFenceFailed = YES; [self issue:@"owner-process-changed"]; return NO; }
  if (CNReferenceDestroyed(self.destroyedElements, element)) { [self issue:@"destroyed-element-retained-during-scan"]; return NO; }
  return YES;
}
- (id)read:(AXUIElementRef)element attribute:(CFStringRef)attribute error:(AXError *)error {
  if (![self mayRead:element]) { *error = kAXErrorInvalidUIElement; return nil; }
  pid_t actual = 0;
  if (AXUIElementGetPid(element, &actual) != kAXErrorSuccess || actual != self.pid) { [self issue:@"cross-pid-or-unowned-element"]; *error = kAXErrorInvalidUIElement; return nil; }
  if (![self mayRead:element]) { *error = kAXErrorInvalidUIElement; return nil; }
  // The SDK defines this timeout per local AX reference, without inheritance.
  // It changes client messaging only; no UI attribute or action is performed.
  *error = AXUIElementSetMessagingTimeout(element, 0.15f);
  if (*error != kAXErrorSuccess) { [self issue:@"client-message-timeout-unavailable"]; return nil; }
  if (![self mayRead:element]) { *error = kAXErrorInvalidUIElement; return nil; }
  CFTypeRef value = NULL; *error = AXUIElementCopyAttributeValue(element, attribute, &value);
  return value ? CFBridgingRelease(value) : nil;
}
- (void)walk:(AXUIElementRef)element depth:(NSUInteger)depth {
  if (![self mayRead:element]) return;
  if (depth > 24 || self.nodes >= 2048) { [self issue:@"structure-budget"]; return; }
  if (CFSetContainsValue(self.seen, element)) return;
  pid_t actual = 0; if (AXUIElementGetPid(element, &actual) != kAXErrorSuccess || actual != self.pid) { [self issue:@"cross-pid-or-unowned-element"]; return; }
  CFSetAddValue(self.seen, element); self.nodes++;
  AXError error; id roleValue = [self read:element attribute:kAXRoleAttribute error:&error];
  if (error != kAXErrorSuccess || ![roleValue isKindOfClass:NSString.class] || !CNKnownRole(roleValue)) { [self issue:@"unknown-or-unreadable-role"]; return; }
  NSString *role = roleValue;
  // This boundary is intentional: no descendant role, text, value, URL or DOM
  // from an ordinary or GAIA document is read by the native observer.
  if ([role isEqualToString:@"AXWebArea"]) { self.webAreas++; [self.shape addObject:@{ @"element": (__bridge id)element, @"role": role, @"excluded": @YES }]; return; }
  id subValue = [self read:element attribute:kAXSubroleAttribute error:&error]; NSString *subrole = nil;
  if (error == kAXErrorSuccess && [subValue isKindOfClass:NSString.class]) subrole = subValue;
  else if (!CNOptionalMissing(error) || subValue) { [self issue:@"unreadable-subrole"]; return; }
  if (!CNKnownSubrole(subrole)) { [self issue:@"unknown-subrole"]; return; }
  NSString *marker = nil; NSNumber *modal = nil;
  if ([role isEqualToString:@"AXSheet"]) marker = @"sheet";
  if ([subrole isEqualToString:@"AXDialog"] || [subrole isEqualToString:@"AXSystemDialog"] ||
      [subrole isEqualToString:@"AXApplicationDialog"] || [subrole isEqualToString:@"AXApplicationAlertDialog"]) marker = @"dialog";
  if ([subrole isEqualToString:@"AXApplicationAlert"]) [self issue:@"native-alert-purpose-unclassified"];
  if ([role isEqualToString:@"AXWindow"]) {
    self.windowsCount++; [self.windows addObject:(__bridge id)element];
    if (!subrole.length) [self issue:@"window-subrole-unavailable"];
    id value = [self read:element attribute:kAXModalAttribute error:&error];
    if (error != kAXErrorSuccess || !value || CFGetTypeID((__bridge CFTypeRef)value) != CFBooleanGetTypeID()) [self issue:@"window-modal-unavailable"];
    else { modal = value; if (modal.boolValue && !marker) marker = @"modal-window"; }
  }
  if (marker) [self.markers addObject:@{ @"element": (__bridge id)element, @"kind": marker }];
  id children = [self read:element attribute:kAXChildrenAttribute error:&error];
  if (error != kAXErrorSuccess || ![children isKindOfClass:NSArray.class]) { [self issue:@"children-unavailable"]; return; }
  if ([children count] > 2048) { [self issue:@"structure-budget"]; return; }
  [self.shape addObject:@{ @"element": (__bridge id)element, @"role": role, @"subrole": subrole ?: @"", @"modal": modal ?: (id)NSNull.null, @"children": children }];
  for (id child in children) { if (!CNElement(child)) { [self issue:@"invalid-child-type"]; continue; } [self walk:(__bridge AXUIElementRef)child depth:depth + 1]; }
}
@end
static CNScan *CNScanApplication(AXUIElementRef application, NSDictionary *identity, NSString *selected, NSString *executable, NSArray *destroyedElements) {
  CNScan *scan = [CNScan new]; scan.pid = [identity[@"pid"] intValue]; scan.identity = identity; scan.executable = executable; scan.destroyedElements = destroyedElements; scan.deadline = CNNow() + 2.0;
  if (!OwnedRoot(selected) || !Recheck(scan.pid, identity, selected, executable)) { scan.ownerFenceFailed = YES; scan.complete = NO; [scan.issues addObject:@"owner-process-unavailable-before-scan"]; return scan; }
  [scan walk:application depth:0];
  if (![scan mayRead:application]) return scan;
  AXError error; id windows = [scan read:application attribute:kAXWindowsAttribute error:&error];
  if (error != kAXErrorSuccess || ![windows isKindOfClass:NSArray.class] || [windows count] > 64) { scan.complete = NO; [scan.issues addObject:@"application-windows-unavailable-or-budget"]; }
  else {
    [scan.shape addObject:@{ @"applicationWindows": windows }];
    for (id window in windows) { if (!CNElement(window)) { scan.complete = NO; [scan.issues addObject:@"invalid-window-type"]; continue; } [scan walk:(__bridge AXUIElementRef)window depth:1]; }
  }
  // An empty or non-window AX inventory is not an absence proof.
  if (!scan.windowsCount) { scan.complete = NO; [scan.issues addObject:@"native-widget-anchor-unavailable"]; }
  return scan;
}
@interface CNWatcher : NSObject
@property pid_t pid;
@property pid_t parentPid;
@property AXUIElementRef application;
@property AXObserverRef observer;
@property BOOL subscriptionsComplete, dirty;
@property BOOL destroyedReferenceBudgetExhausted;
@property NSUInteger eventSequence, destroyedSequence, destroyedMarkers, budgetSequence, sampleSequence;
@property(strong) NSString *observationId;
@property(strong) NSDictionary *identity;
@property(strong) NSDictionary *parentIdentity;
@property(strong) NSString *selected, *executable;
@property(strong) NSMutableArray *markers, *layoutWindows, *destroyedElements;
@property(strong) NSMutableSet *issues;
- (void)registerScan:(CNScan *)scan;
- (void)notification:(CFStringRef)notification element:(AXUIElementRef)element;
@end
static void CNNotification(AXObserverRef observer, AXUIElementRef element, CFStringRef notification, void *context) { (void)observer; [(__bridge CNWatcher *)context notification:notification element:element]; }
@implementation CNWatcher
- (instancetype)init { if ((self = [super init])) { _subscriptionsComplete = YES; _dirty = YES; _markers = [NSMutableArray array]; _layoutWindows = [NSMutableArray array]; _destroyedElements = [NSMutableArray array]; _issues = [NSMutableSet set]; _observationId = NSUUID.UUID.UUIDString; } return self; }
- (void)subscriptionIssue { self.subscriptionsComplete = NO; [self.issues addObject:@"notification-coverage-unavailable"]; }
- (void)registerScan:(CNScan *)scan {
  if (self.destroyedReferenceBudgetExhausted || scan.ownerFenceFailed || !Recheck(self.pid, self.identity, self.selected, self.executable)) { [self subscriptionIssue]; return; }
  for (NSDictionary *marker in scan.markers) {
    AXUIElementRef element = (__bridge AXUIElementRef)marker[@"element"]; BOOL known = NO;
    if (CNReferenceDestroyed(self.destroyedElements, element) || !CNExactProcessAlive(self.pid, self.identity, self.executable)) { [self subscriptionIssue]; continue; }
    for (NSDictionary *old in self.markers) if (CFEqual((__bridge CFTypeRef)old[@"element"], element)) { known = YES; break; }
    if (known) continue;
    if (self.markers.count >= 128) { [self subscriptionIssue]; continue; }
    AXError result = AXObserverAddNotification(self.observer, element, kAXUIElementDestroyedNotification, (__bridge void *)self);
    if (result != kAXErrorSuccess && result != kAXErrorNotificationAlreadyRegistered) { [self subscriptionIssue]; continue; }
    [self.markers addObject:marker];
  }
  for (id value in scan.windows) {
    AXUIElementRef element = (__bridge AXUIElementRef)value; BOOL known = NO;
    if (CNReferenceDestroyed(self.destroyedElements, element) || !CNExactProcessAlive(self.pid, self.identity, self.executable)) { [self subscriptionIssue]; continue; }
    for (id old in self.layoutWindows) if (CFEqual((__bridge CFTypeRef)old, element)) { known = YES; break; }
    if (known) continue;
    if (self.layoutWindows.count >= 128) { [self subscriptionIssue]; continue; }
    for (id name in @[ (__bridge id)kAXLayoutChangedNotification, (__bridge id)kAXUIElementDestroyedNotification ]) {
      if (CNReferenceDestroyed(self.destroyedElements, element) || !CNExactProcessAlive(self.pid, self.identity, self.executable)) { [self subscriptionIssue]; break; }
      AXError result = AXObserverAddNotification(self.observer, element, (__bridge CFStringRef)name, (__bridge void *)self);
      if (result != kAXErrorSuccess && result != kAXErrorNotificationAlreadyRegistered) [self subscriptionIssue];
    }
    [self.layoutWindows addObject:value];
  }
}
- (void)notification:(CFStringRef)notification element:(AXUIElementRef)element {
  self.dirty = YES; self.eventSequence++;
  if (CFEqual(notification, kAXUIElementDestroyedNotification)) {
    // Apple explicitly permits CFEqual on a destroyed local AX reference and
    // forbids passing that destroyed element back to the AX reading APIs.
    if (!CNReferenceDestroyed(self.destroyedElements, element)) {
      if (self.destroyedElements.count >= 2048) { self.destroyedReferenceBudgetExhausted = YES; [self subscriptionIssue]; [self.issues addObject:@"destroyed-reference-budget"]; }
      else [self.destroyedElements addObject:(__bridge id)element];
    }
    for (NSDictionary *marker in [self.markers copy]) if (CFEqual((__bridge CFTypeRef)marker[@"element"], element)) {
      self.destroyedMarkers++; self.destroyedSequence = self.eventSequence; [self.markers removeObject:marker];
    }
    for (id old in [self.layoutWindows copy]) if (CFEqual((__bridge CFTypeRef)old, element)) [self.layoutWindows removeObject:old];
  }
}
@end
static void CNEmit(NSDictionary *value) { Output(value); fflush(stdout); }
static NSDictionary *CNIdentityArgument(NSString *argument) {
  if (!argument || argument.length > 96) return nil;
  NSArray *parts = [argument componentsSeparatedByString:@":"]; if (parts.count != 3) return nil;
  NSMutableArray *numbers = [NSMutableArray array];
  for (NSString *part in parts) {
    if (!part.length || part.length > 20 || [part rangeOfCharacterFromSet:NSCharacterSet.decimalDigitCharacterSet.invertedSet].location != NSNotFound) return nil;
    const char *raw = part.UTF8String; char *end = NULL; errno = 0; unsigned long long number = strtoull(raw, &end, 10);
    if (errno || !end || *end) return nil; [numbers addObject:@(number)];
  }
  if (![numbers[0] unsignedLongLongValue] || [numbers[0] unsignedLongLongValue] > INT_MAX || ![numbers[1] unsignedLongLongValue] || [numbers[2] unsignedLongLongValue] >= 1000000) return nil;
  NSDictionary *identity = @{ @"pid": numbers[0], @"startedAtSeconds": numbers[1], @"startedAtMicroseconds": numbers[2] };
  return [IdentityArgument(identity) isEqualToString:argument] ? identity : nil;
}
static NSDictionary *CNUnknownState(NSDictionary *identity, NSString *reason, NSString *mode, NSString *phase, CNWatcher *watcher) {
  return @{ @"ok": @YES, @"version": @1, @"schema": @"ChatNPDChromeNativeConfirmationState.v1", @"operation": @"confirmation-state", @"mode": mode, @"phase": phase,
    @"verificationComplete": @NO, @"matches": @[], @"state": @"unknown", @"nativeScopeCoverageComplete": @NO, @"structureCoverageComplete": @NO, @"identityStable": @NO,
    @"nativeMarkerPresenceObserved": NSNull.null, @"markerCounts": @{ @"sheet": NSNull.null, @"dialog": NSNull.null, @"modal-window": NSNull.null },
    @"noNativeConfirmationInCoveredScope": NSNull.null, @"noNativeConfirmationUI": NSNull.null,
    @"reason": reason, @"expectedIdentity": identity ?: NSNull.null,
    @"observation": @{ @"id": watcher.observationId ?: NSNull.null, @"observerRegistered": @(watcher && watcher.observer), @"armed": @NO,
      @"eventSequence": @(watcher.eventSequence), @"sampleSequence": @(watcher.sampleSequence), @"registeredMarkerDestroyedSequence": @(watcher.destroyedSequence), @"registeredMarkerDestroyedEvents": @(watcher.destroyedMarkers),
      @"closureObserved": @NO, @"closureSource": @"none", @"budgetSequence": @(watcher.budgetSequence),
      @"notificationsContinuousAcrossBudgets": @(watcher && watcher.observer && ![phase isEqualToString:@"observer-ended"]), @"watcherEndedIsNotActionEnded": @YES },
    @"coverage": @{ @"scope": @"owned-chrome-pid-native-widget-structure-outside-webareas", @"allNativeAuthenticationSurfacesCovered": @NO,
      @"osAndOtherPidAuthentication": @"excluded-unknown", @"gaiaTargets": @"excluded-engine-must-enumerate", @"unexposedOrUnrecognizedStructures": @"unknown",
      @"readAttributes": @[ @"AXRole", @"AXSubrole", @"AXChildren", @"AXWindows", @"AXModal" ], @"actionPerformed": @NO, @"textOrTitleOrValueRead": @NO, @"screenshotCaptured": @NO },
    @"issues": @[ reason ] };
}
static NSDictionary *CNState(AXUIElementRef application, CNWatcher *watcher, NSDictionary *identity, NSString *selected, NSString *executable, NSString *phase, NSString *mode) {
  pid_t pid = [identity[@"pid"] intValue];
  if (!OwnedRoot(selected) || !Recheck(pid, identity, selected, executable)) return CNUnknownState(identity, @"owner-process-unavailable-before-scan", mode, phase, watcher);
  if (watcher && (getppid() != watcher.parentPid || ![Identity(watcher.parentPid) isEqualToDictionary:watcher.parentIdentity])) return CNUnknownState(identity, @"observer-parent-ended-before-scan", mode, phase, watcher);
  if (CNStopRequested) return CNUnknownState(identity, @"observer-stop-before-scan", mode, phase, watcher);
  if (watcher.destroyedReferenceBudgetExhausted) return CNUnknownState(identity, @"destroyed-reference-budget", mode, phase, watcher);
  CNScan *first = CNScanApplication(application, identity, selected, executable, watcher.destroyedElements); if (watcher) [watcher registerScan:first];
  if (first.ownerFenceFailed) return CNUnknownState(identity, @"owner-process-changed-during-scan", mode, phase, watcher);
  NSUInteger sequence = watcher.eventSequence;
  if (watcher) CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.01, true);
  if (!OwnedRoot(selected) || !Recheck(pid, identity, selected, executable)) return CNUnknownState(identity, @"owner-process-changed-before-second-scan", mode, phase, watcher);
  if (watcher.destroyedReferenceBudgetExhausted) return CNUnknownState(identity, @"destroyed-reference-budget", mode, phase, watcher);
  CNScan *last = CNScanApplication(application, identity, selected, executable, watcher.destroyedElements); if (watcher) [watcher registerScan:last];
  if (last.ownerFenceFailed) return CNUnknownState(identity, @"owner-process-changed-during-second-scan", mode, phase, watcher);
  if (watcher) CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.001, true);
  BOOL stable = [first.shape isEqualToArray:last.shape] && (!watcher || sequence == watcher.eventSequence);
  BOOL ownerVerified = OwnedRoot(selected) && Recheck(pid, identity, selected, executable);
  if (!ownerVerified) return CNUnknownState(identity, @"owner-process-changed-after-scan", mode, phase, watcher);
  if (CNStopRequested) return CNUnknownState(identity, @"observer-stop-after-scan", mode, phase, watcher);
  if (watcher && (getppid() != watcher.parentPid || ![Identity(watcher.parentPid) isEqualToDictionary:watcher.parentIdentity])) return CNUnknownState(identity, @"observer-parent-ended-after-scan", mode, phase, watcher);
  NSMutableSet *issues = [first.issues mutableCopy]; [issues unionSet:last.issues];
  if (!stable) [issues addObject:@"structure-changed-during-observation"];
  if (watcher) [issues unionSet:watcher.issues];
  BOOL structureComplete = ownerVerified && first.complete && last.complete && stable;
  BOOL complete = structureComplete && (!watcher || watcher.subscriptionsComplete);
  BOOL outstandingMarker = watcher && watcher.markers.count > 0;
  if (outstandingMarker && !last.markers.count) { complete = NO; [issues addObject:@"registered-marker-not-yet-destroyed"]; }
  NSString *state = !complete ? @"unknown" : last.markers.count ? @"present" : @"absent-in-scope";
  BOOL closure = watcher && complete && !last.markers.count && !outstandingMarker && watcher.destroyedSequence > 0;
  NSMutableDictionary *counts = [@{ @"sheet": @0, @"dialog": @0, @"modal-window": @0 } mutableCopy];
  for (NSDictionary *marker in last.markers) counts[marker[@"kind"]] = @([counts[marker[@"kind"]] unsignedIntegerValue] + 1);
  return @{ @"ok": @YES, @"version": @1, @"schema": @"ChatNPDChromeNativeConfirmationState.v1", @"operation": @"confirmation-state", @"mode": mode, @"phase": phase,
    @"verificationComplete": @(ownerVerified), @"matches": ownerVerified ? @[ identity ] : @[],
    @"state": state, @"nativeMarkerPresenceObserved": @(last.markers.count > 0), @"markerCounts": counts,
    @"nativeScopeCoverageComplete": @(complete), @"structureCoverageComplete": @(structureComplete), @"identityStable": @(ownerVerified),
    @"noNativeConfirmationInCoveredScope": complete ? @(!last.markers.count) : (id)NSNull.null,
    @"noNativeConfirmationUI": NSNull.null,
    @"observation": @{ @"id": watcher.observationId ?: NSNull.null, @"observerRegistered": @(watcher != nil), @"armed": @(watcher && complete),
      @"eventSequence": @(watcher.eventSequence), @"sampleSequence": @(watcher.sampleSequence), @"registeredMarkerDestroyedSequence": @(watcher.destroyedSequence), @"registeredMarkerDestroyedEvents": @(watcher.destroyedMarkers),
      @"closureObserved": @(closure), @"closureSource": closure ? @"registered-owned-marker-AXUIElementDestroyed-and-complete-post-clear" : @"none",
      @"budgetSequence": @(watcher.budgetSequence), @"notificationsContinuousAcrossBudgets": @(watcher != nil) },
    @"coverage": @{ @"scope": @"owned-chrome-pid-native-widget-structure-outside-webareas", @"nodesRead": @(last.nodes), @"webAreasExcluded": @(last.webAreas),
      @"allNativeAuthenticationSurfacesCovered": @NO, @"gaiaTargets": @"excluded-engine-must-enumerate", @"osAndOtherPidAuthentication": @"excluded-unknown",
      @"unexposedOrUnrecognizedStructures": @"unknown", @"readAttributes": @[ @"AXRole", @"AXSubrole", @"AXChildren", @"AXWindows", @"AXModal" ],
      @"actionPerformed": @NO, @"textOrTitleOrValueRead": @NO, @"screenshotCaptured": @NO },
    @"issues": issues.allObjects };
}
static void CNUnknown(NSDictionary *identity, NSString *reason, NSString *mode, NSString *phase, CNWatcher *watcher) {
  CNEmit(CNUnknownState(identity, reason, mode, phase, watcher));
}
static int CNConfirmation(int argc, const char **argv) {
  if ((argc != 5 && argc != 6) || (argc == 6 && strcmp(argv[5], "observe") != 0)) { Output(@{ @"ok": @NO, @"code": @"invalid-request" }); return 2; }
  NSString *selected = [NSString stringWithUTF8String:argv[2]], *executable = [NSString stringWithUTF8String:argv[3]], *argument = [NSString stringWithUTF8String:argv[4]];
  NSDictionary *identity = CNIdentityArgument(argument); NSString *mode = argc == 6 ? @"observe" : @"snapshot";
  if (!identity || !selected || !executable || ![selected isAbsolutePath] || ![executable isAbsolutePath] ||
      ![selected isEqualToString:selected.stringByStandardizingPath] || ![executable isEqualToString:executable.stringByStandardizingPath] || !OwnedRoot(selected)) {
    Output(@{ @"ok": @NO, @"code": @"invalid-request" }); return 2;
  }
  pid_t pid = [identity[@"pid"] intValue];
  if (!Recheck(pid, identity, selected, executable)) { CNUnknown(identity, @"owner-process-unavailable", mode, @"unavailable", nil); return 0; }
  if (!AXIsProcessTrusted()) { CNUnknown(identity, @"accessibility-permission-unavailable-no-prompt", mode, @"unavailable", nil); return 0; }
  AXUIElementRef application = AXUIElementCreateApplication(pid); if (!application) { CNUnknown(identity, @"accessibility-application-unavailable", mode, @"unavailable", nil); return 0; }
  // This sets the client-side message timeout only, not an AX UI attribute or
  // action. It keeps each allowed metadata read bounded without a TCC prompt.
  if (AXUIElementSetMessagingTimeout(application, 0.15f) != kAXErrorSuccess) { CFRelease(application); CNUnknown(identity, @"client-message-timeout-unavailable", mode, @"unavailable", nil); return 0; }
  if (argc == 5) { CNEmit(CNState(application, nil, identity, selected, executable, @"snapshot", mode)); CFRelease(application); return 0; }
  CNWatcher *watcher = [CNWatcher new]; watcher.pid = pid; watcher.application = application; watcher.identity = identity; watcher.selected = selected; watcher.executable = executable;
  AXObserverRef observer = NULL; AXError error = AXObserverCreate(pid, CNNotification, &observer);
  if (error != kAXErrorSuccess || !observer) { CFRelease(application); CNUnknown(identity, @"accessibility-observer-unavailable", mode, @"unavailable", watcher); return 0; }
  watcher.observer = observer;
  for (id name in @[ (__bridge id)kAXWindowCreatedNotification, (__bridge id)kAXSheetCreatedNotification, (__bridge id)kAXLayoutChangedNotification ]) {
    if (!CNExactProcessAlive(pid, identity, executable)) { watcher.subscriptionsComplete = NO; [watcher.issues addObject:@"owner-process-changed-before-subscription"]; break; }
    AXError result = AXObserverAddNotification(observer, application, (__bridge CFStringRef)name, (__bridge void *)watcher);
    if (result != kAXErrorSuccess && result != kAXErrorNotificationAlreadyRegistered) { watcher.subscriptionsComplete = NO; [watcher.issues addObject:@"application-notification-coverage-unavailable"]; }
  }
  CFRunLoopSourceRef runLoopSource = AXObserverGetRunLoopSource(observer); CFRunLoopAddSource(CFRunLoopGetCurrent(), runLoopSource, kCFRunLoopDefaultMode);
  pid_t parent = getppid(); NSDictionary *parentIdentity = Identity(parent);
  watcher.parentPid = parent; watcher.parentIdentity = parentIdentity;
  int originalFlags = fcntl(STDIN_FILENO, F_GETFL, 0);
  BOOL inputReady = originalFlags >= 0 && fcntl(STDIN_FILENO, F_SETFL, originalFlags | O_NONBLOCK) == 0;
  if (!parentIdentity || !inputReady) { watcher.subscriptionsComplete = NO; [watcher.issues addObject:@"observer-owner-control-unavailable"]; }
  signal(SIGTERM, CNSignal); signal(SIGINT, CNSignal); signal(SIGHUP, CNSignal); signal(SIGPIPE, SIG_IGN);
  CNEmit(CNState(application, watcher, identity, selected, executable, @"armed", mode));
  double nextBudget = CNNow() + 30.0; char controls[128] = {0}; size_t used = 0; NSString *endReason = @"owner-control-ended";
  while (!CNStopRequested) {
    @autoreleasepool {
      if (ferror(stdout)) { endReason = @"observer-output-unavailable"; break; }
      if (!parentIdentity || getppid() != parent || ![Identity(parent) isEqualToDictionary:parentIdentity]) { endReason = @"observer-parent-ended"; break; }
      if (!Recheck(pid, identity, selected, executable)) { endReason = @"owner-process-ended-or-changed"; break; }
      if (inputReady) {
        ssize_t count = read(STDIN_FILENO, controls + used, sizeof(controls) - used);
        if (count == 0) { endReason = @"observer-control-eof"; break; }
        if (count > 0) {
          used += (size_t)count; BOOL stopped = NO;
          for (size_t at = 0; at < used; at++) if (controls[at] == '\n') {
            if (at == 6 && memcmp(controls, "sample", 6) == 0) { watcher.sampleSequence++; watcher.dirty = YES; }
            else if (at == 4 && memcmp(controls, "stop", 4) == 0) { stopped = YES; endReason = @"observer-stop-request"; }
            else { watcher.subscriptionsComplete = NO; [watcher.issues addObject:@"invalid-observer-control"]; }
            memmove(controls, controls + at + 1, used - at - 1); used -= at + 1; at = (size_t)-1;
          }
          if (stopped) break;
          if (used == sizeof(controls)) { Wipe(controls, sizeof(controls)); used = 0; watcher.subscriptionsComplete = NO; [watcher.issues addObject:@"observer-control-budget"]; }
        } else if (errno != EAGAIN && errno != EWOULDBLOCK && errno != EINTR) { endReason = @"observer-control-unavailable"; break; }
      }
      CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.05, true);
      BOOL budget = CNNow() >= nextBudget;
      if (watcher.dirty || budget) {
        watcher.dirty = NO; if (budget) { watcher.budgetSequence++; nextBudget = CNNow() + 30.0; }
        CNEmit(CNState(application, watcher, identity, selected, executable, budget ? @"budget" : @"state", mode));
      }
    }
  }
  if (CNStopRequested) endReason = @"observer-signal-ended";
  CNUnknown(identity, endReason, mode, @"observer-ended", watcher);
  Wipe(controls, sizeof(controls)); if (originalFlags >= 0) fcntl(STDIN_FILENO, F_SETFL, originalFlags);
  CFRunLoopRemoveSource(CFRunLoopGetCurrent(), runLoopSource, kCFRunLoopDefaultMode);
  CFRelease(observer); CFRelease(application); return 0;
}

int main(int argc, const char **argv) {
  @autoreleasepool {
    if (argc >= 2 && strcmp(argv[1], "confirmation-state") == 0) return CNConfirmation(argc, argv);
    if (argc != 4 && argc != 5) { Output(@{ @"ok": @NO, @"code": @"invalid-request" }); return 2; }
    NSString *operation = [NSString stringWithUTF8String:argv[1]], *selected = [NSString stringWithUTF8String:argv[2]], *executable = [NSString stringWithUTF8String:argv[3]];
    BOOL presentationOperation = [@[ @"hide", @"presentation-state", @"present-window" ] containsObject:operation];
    NSString *expectedIdentity = argc == 5 ? [NSString stringWithUTF8String:argv[4]] : nil;
    if (![@[ @"inspect", @"focus", @"quit", @"assert-removable", @"hide", @"presentation-state", @"present-window" ] containsObject:operation] ||
        (presentationOperation ? argc != 5 || !expectedIdentity || expectedIdentity.length > 96 : argc != 4) ||
        !selected || !executable || ![selected isAbsolutePath] || ![executable isAbsolutePath] ||
        ![selected isEqualToString:selected.stringByStandardizingPath] ||
        ![executable isEqualToString:executable.stringByStandardizingPath] ||
        !(OwnedRoot(selected) || ([operation isEqualToString:@"inspect"] && IsDesktopRoot(selected)))) {
      Output(@{ @"ok": @NO, @"code": @"invalid-request" }); return 2;
    }
    NSMutableArray *matches = [NSMutableArray array]; BOOL complete = YES;
    NSMutableDictionary<NSNumber *, NSRunningApplication *> *applications = [NSMutableDictionary dictionary];
    NSOrderedSet<NSNumber *> *pids = CandidatePIDs(applications, &complete);
    for (NSNumber *number in pids) {
      pid_t pid = number.intValue; NSRunningApplication *application = applications[number];
      struct proc_bsdinfo info; errno = 0;
      if (!BSDInfo(pid, &info)) { if (errno != ESRCH) complete = NO; continue; }
      if (info.pbi_uid != getuid()) continue;
      BOOL namedChrome = strncmp(info.pbi_name, "Google Chrome", sizeof(info.pbi_name)) == 0 || strncmp(info.pbi_comm, "Google Chrome", sizeof(info.pbi_comm)) == 0;
      NSString *processPath = ProcessPath(pid);
      if (!processPath) { if (application || namedChrome) complete = NO; continue; }
      BOOL exactExecutable = [processPath isEqualToString:executable];
      if (!exactExecutable && !application && !namedChrome) continue;
      NSDictionary *identity = Identity(pid); if (!identity) { complete = NO; continue; }
      BOOL valid = NO; NSString *root = UserDataRoot(pid, &valid);
      if (!valid) { complete = NO; continue; }
      // A desktop root can only be inspected. Existing Chrome data or windows
      // never become targets of focus, normal quit, or removal in this helper.
      if (!IsSelectedRoot(root, selected)) continue;
      if (!exactExecutable || !Recheck(pid, identity, selected, executable)) { complete = NO; continue; }
      [matches addObject:identity];
    }
    BOOL running = matches.count > 0, activationRequested = NO, terminationRequested = NO, focused = NO;
    if (matches.count > 1) complete = NO;
    if ([@[ @"focus", @"quit" ] containsObject:operation] && complete && matches.count == 1) {
      NSDictionary *identity = matches[0]; pid_t pid = [identity[@"pid"] intValue];
      NSRunningApplication *application = [NSRunningApplication runningApplicationWithProcessIdentifier:pid];
      if (!application || application.terminated || ![application.bundleIdentifier isEqualToString:@"com.google.Chrome"] || !Recheck(pid, identity, selected, executable)) complete = NO;
      else if ([operation isEqualToString:@"focus"]) activationRequested = [application activateWithOptions:0];
      else terminationRequested = [application terminate];
      if ([operation isEqualToString:@"focus"] && complete) {
        NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:0.35];
        do {
          focused = SelectedWindowIsFront(pid);
          if (focused || !activationRequested) break;
          [[NSRunLoop currentRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.02]];
        } while (deadline.timeIntervalSinceNow > 0);
        if (focused && !Recheck(pid, identity, selected, executable)) { focused = NO; complete = NO; }
      }
    }
    BOOL hideRequested = NO, unhideRequested = NO, presentationObserved = NO, hidden = NO, windowsObserved = NO;
    NSUInteger onScreenWindows = 0;
    if (presentationOperation && complete && matches.count == 1) {
      NSDictionary *identity = matches[0]; pid_t pid = [identity[@"pid"] intValue];
      NSRunningApplication *application = [NSRunningApplication runningApplicationWithProcessIdentifier:pid];
      if (![[IdentityArgument(identity) copy] isEqualToString:expectedIdentity] || !application || application.terminated || ![application.bundleIdentifier isEqualToString:@"com.google.Chrome"] || !Recheck(pid, identity, selected, executable)) complete = NO;
      else {
        if ([operation isEqualToString:@"hide"]) hideRequested = [application hide];
        // Main admits this only for an explicit Google action. Display
        // observation does not establish a Google account or authentication.
        if ([operation isEqualToString:@"present-window"]) {
          unhideRequested = [application unhide];
          if (!Recheck(pid, identity, selected, executable)) complete = NO;
          else activationRequested = [application activateWithOptions:0];
        }
        NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:0.5];
        do {
          if (!complete || !Recheck(pid, identity, selected, executable)) { complete = NO; break; }
          hidden = application.hidden;
          onScreenWindows = OnScreenWindowCount(pid, &windowsObserved);
          if ([operation isEqualToString:@"present-window"]) {
            focused = SelectedWindowIsFront(pid);
            if (!hidden && windowsObserved && onScreenWindows > 0 && focused) break;
          } else if (![operation isEqualToString:@"hide"] || (hidden && windowsObserved && onScreenWindows == 0)) break;
          [[NSRunLoop currentRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.02]];
        } while (deadline.timeIntervalSinceNow > 0);
        presentationObserved = complete && windowsObserved && Recheck(pid, identity, selected, executable);
        if (!presentationObserved) complete = NO;
      }
    } else if (presentationOperation) complete = NO;
    Output(@{ @"ok": @YES, @"version": @1, @"verificationComplete": @(complete), @"running": @(running),
              @"matches": matches, @"activationRequested": @(activationRequested), @"focused": @(focused), @"terminationRequested": @(terminationRequested),
              @"inspectionScope": @"current-user-processes-and-running-applications",
              @"hideRequested": @(hideRequested), @"unhideRequested": @(unhideRequested), @"presentationObserved": @(presentationObserved),
              @"windowPresented": @(presentationObserved && !hidden && onScreenWindows > 0 && focused),
              @"hidden": presentationObserved ? @(hidden) : (id)NSNull.null,
              @"onScreenWindows": presentationObserved ? @(onScreenWindows) : (id)NSNull.null });
    if ([operation isEqualToString:@"assert-removable"]) return !complete ? 11 : running ? 10 : 0;
    return 0;
  }
}
