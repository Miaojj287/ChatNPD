#import <Foundation/Foundation.h>
#include <libproc.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <fcntl.h>
#include <errno.h>
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

// The close-on-exec lock remains held until execv atomically replaces the
// launcher. A second Finder launch waits, then observes the running runtime
// and leaves its live profile state untouched.
static int retirement_lock = -1;

static int retired_error(const char *message) {
  fprintf(stderr, "ChatNPD: browser profile cleanup: %s\n", message);
  return 1;
}

static int matching_runtime(const char *runtime) {
  int bytes = proc_listpids(PROC_ALL_PIDS, 0, NULL, 0);
  if (bytes <= 0 || bytes > 16 * 1024 * 1024) return -1;
  size_t capacity = (size_t)bytes + 4096;
  pid_t *pids = calloc(1, capacity);
  if (!pids) return -1;
  int filled = proc_listpids(PROC_ALL_PIDS, 0, pids, (int)capacity);
  if (filled <= 0 || (size_t)filled >= capacity) { free(pids); return -1; }
  int result = 0;
  size_t count = (size_t)filled / sizeof(pid_t);
  for (size_t index = 0; index < count; index++) {
    if (pids[index] <= 0 || pids[index] == getpid()) continue;
    char executable[PROC_PIDPATHINFO_MAXSIZE];
    int length = proc_pidpath(pids[index], executable, sizeof(executable));
    if (length > 0 && strcmp(executable, runtime) == 0) { result = 1; break; }
  }
  free(pids);
  return result;
}

static BOOL valid_profile_id(id value) {
  if (![value isKindOfClass:NSString.class]) return NO;
  const char *text = [(NSString *)value UTF8String];
  if (!text || strlen(text) != 36 || text[14] != '4' || !strchr("89ab", text[19])) return NO;
  for (size_t index = 0; index < 36; index++) {
    if (index == 8 || index == 13 || index == 18 || index == 23) {
      if (text[index] != '-') return NO;
    } else if (!strchr("0123456789abcdef", text[index])) return NO;
  }
  return YES;
}

static BOOL directory_chain(NSString *path, BOOL allowMissing) {
  if (![path isAbsolutePath]) return NO;
  NSString *current = @"/";
  NSArray<NSString *> *components = path.pathComponents;
  for (NSUInteger index = 1; index < components.count; index++) {
    NSString *component = components[index];
    if ([component isEqualToString:@"."] || [component isEqualToString:@".."] || !component.length) return NO;
    current = [current stringByAppendingPathComponent:component];
    struct stat info;
    if (lstat(current.fileSystemRepresentation, &info) != 0) return allowMissing && errno == ENOENT;
    if (!S_ISDIR(info.st_mode) || S_ISLNK(info.st_mode)) return NO;
  }
  return YES;
}

static BOOL same_file(const struct stat *left, const struct stat *right) {
  return left->st_dev == right->st_dev && left->st_ino == right->st_ino && left->st_size == right->st_size &&
    left->st_mtimespec.tv_sec == right->st_mtimespec.tv_sec && left->st_mtimespec.tv_nsec == right->st_mtimespec.tv_nsec &&
    left->st_ctimespec.tv_sec == right->st_ctimespec.tv_sec && left->st_ctimespec.tv_nsec == right->st_ctimespec.tv_nsec;
}

static NSData *read_regular(NSString *path, size_t maximum, struct stat *snapshot, BOOL *missing) {
  *missing = NO;
  if (!directory_chain(path.stringByDeletingLastPathComponent, YES)) return nil;
  int descriptor = open(path.fileSystemRepresentation, O_RDONLY | O_NOFOLLOW | O_CLOEXEC);
  if (descriptor < 0) { *missing = errno == ENOENT; return nil; }
  struct stat before, after, current;
  if (fstat(descriptor, &before) != 0 || !S_ISREG(before.st_mode) || before.st_uid != getuid() ||
      before.st_size < 0 || (uint64_t)before.st_size > maximum) { close(descriptor); return nil; }
  NSMutableData *data = [NSMutableData dataWithLength:(NSUInteger)before.st_size];
  size_t position = 0;
  while (position < (size_t)before.st_size) {
    ssize_t received = read(descriptor, (char *)data.mutableBytes + position, (size_t)before.st_size - position);
    if (received < 0 && errno == EINTR) continue;
    if (received <= 0) { close(descriptor); return nil; }
    position += (size_t)received;
  }
  BOOL valid = fstat(descriptor, &after) == 0 && lstat(path.fileSystemRepresentation, &current) == 0 &&
    S_ISREG(current.st_mode) && !S_ISLNK(current.st_mode) && same_file(&before, &after) && same_file(&before, &current);
  close(descriptor);
  if (!valid) return nil;
  if (snapshot) *snapshot = before;
  return data;
}

static NSSet<NSString *> *retired_ids(NSData *data) {
  id document = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
  if (![document isKindOfClass:NSDictionary.class]) return nil;
  id version = document[@"version"];
  if (![version isKindOfClass:NSNumber.class] || CFGetTypeID((__bridge CFTypeRef)version) == CFBooleanGetTypeID() ||
      [version doubleValue] != 1) return nil;
  id rows = document[@"profiles"];
  if (![rows isKindOfClass:NSArray.class] || [rows count] < 1 || [rows count] > 50) return nil;
  NSMutableSet<NSString *> *live = [NSMutableSet set];
  for (id row in rows) {
    if (![row isKindOfClass:NSDictionary.class]) return nil;
    id identifier = row[@"id"];
    if (!([identifier isEqual:@"default"] || valid_profile_id(identifier)) || [live containsObject:identifier]) return nil;
    [live addObject:identifier];
  }
  if (![live containsObject:@"default"] || ![live containsObject:document[@"activeProfileId"]]) return nil;
  id pending = document[@"pendingDeletions"] ?: @[];
  id tombstones = document[@"retiredTabs"] ?: @{};
  if (![pending isKindOfClass:NSArray.class] || ![tombstones isKindOfClass:NSDictionary.class] ||
      [pending count] > 16384 || [tombstones count] > 100000) return nil;
  NSMutableSet<NSString *> *retired = [NSMutableSet set];
  for (id identifier in pending) {
    if (!valid_profile_id(identifier)) return nil;
    if (![live containsObject:identifier]) [retired addObject:identifier];
  }
  for (id key in tombstones) {
    id identifier = tombstones[key];
    if (![key isKindOfClass:NSString.class] || [key length] > 1024 || !valid_profile_id(identifier)) return nil;
    if (![live containsObject:identifier]) [retired addObject:identifier];
  }
  return retired;
}

static BOOL trim_dictionary(NSMutableDictionary *dictionary, NSSet<NSString *> *names, NSUInteger *removed) {
  if (![dictionary isKindOfClass:NSMutableDictionary.class]) return NO;
  for (NSString *name in names) if (dictionary[name] != nil) { [dictionary removeObjectForKey:name]; (*removed)++; }
  return YES;
}

static BOOL trim_array(NSMutableDictionary *parent, NSString *key, NSSet<NSString *> *names, NSUInteger *removed) {
  id value = parent[key];
  if (value == nil) return YES;
  if (![value isKindOfClass:NSArray.class]) return NO;
  NSMutableArray *filtered = [NSMutableArray array];
  for (id entry in value) {
    if (![entry isKindOfClass:NSString.class]) return NO;
    if ([names containsObject:entry]) (*removed)++; else [filtered addObject:entry];
  }
  parent[key] = filtered;
  return YES;
}

static BOOL write_atomic(NSString *path, NSData *data, const struct stat *before) {
  if (!directory_chain(path.stringByDeletingLastPathComponent, NO)) return NO;
  NSString *temporary = [path.stringByDeletingLastPathComponent stringByAppendingPathComponent:
    [@".chatnpd-retired-local-state-" stringByAppendingString:NSUUID.UUID.UUIDString]];
  int descriptor = open(temporary.fileSystemRepresentation, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0600);
  if (descriptor < 0) return NO;
  BOOL valid = fchmod(descriptor, 0600) == 0;
  size_t position = 0;
  while (valid && position < data.length) {
    ssize_t written = write(descriptor, (const char *)data.bytes + position, data.length - position);
    if (written < 0 && errno == EINTR) continue;
    if (written <= 0) { valid = NO; break; }
    position += (size_t)written;
  }
  if (valid) valid = fsync(descriptor) == 0;
  if (close(descriptor) != 0) valid = NO;
  struct stat current;
  if (valid) valid = lstat(path.fileSystemRepresentation, &current) == 0 && S_ISREG(current.st_mode) &&
    !S_ISLNK(current.st_mode) && same_file(before, &current);
  if (valid) valid = rename(temporary.fileSystemRepresentation, path.fileSystemRepresentation) == 0;
  if (!valid) unlink(temporary.fileSystemRepresentation);
  return valid;
}

static BOOL trim_local_state(NSString *path, NSSet<NSString *> *names, NSUInteger *removed) {
  struct stat before; BOOL missing;
  NSData *source = read_regular(path, 32 * 1024 * 1024, &before, &missing);
  if (!source) return missing;
  id original = [NSJSONSerialization JSONObjectWithData:source options:0 error:nil];
  id next = [NSJSONSerialization JSONObjectWithData:source options:NSJSONReadingMutableContainers error:nil];
  if (![original isKindOfClass:NSDictionary.class] || ![next isKindOfClass:NSMutableDictionary.class]) return NO;
  NSUInteger edits = 0;
  id profile = next[@"profile"];
  if (profile != nil) {
    if (![profile isKindOfClass:NSMutableDictionary.class]) return NO;
    id cache = profile[@"info_cache"];
    if (cache != nil && !trim_dictionary(cache, names, &edits)) return NO;
    if (!trim_array(profile, @"profiles_order", names, &edits) || !trim_array(profile, @"last_active_profiles", names, &edits)) return NO;
    id last = profile[@"last_used"];
    if (last != nil && ![last isKindOfClass:NSString.class]) return NO;
    if (last != nil && [names containsObject:last]) { profile[@"last_used"] = @"Default"; edits++; }
  }
  id groups = next[@"variations_google_groups"];
  if (groups != nil && !trim_dictionary(groups, names, &edits)) return NO;
  if (!edits) return YES;

  // The only mutable branches are the exact profile registration fields above.
  // All other original JSON values remain present and semantically unchanged.
  NSSet *allowed = [NSSet setWithArray:@[@"profile", @"variations_google_groups"]];
  for (id key in original) if (![allowed containsObject:key] && ![original[key] isEqual:next[key]]) return NO;
  NSDictionary *oldProfile = original[@"profile"];
  for (id key in oldProfile) if (![@[@"info_cache", @"profiles_order", @"last_active_profiles", @"last_used"] containsObject:key] &&
      ![oldProfile[key] isEqual:profile[key]]) return NO;
  NSData *output = [NSJSONSerialization dataWithJSONObject:next options:0 error:nil];
  id roundTrip = output ? [NSJSONSerialization JSONObjectWithData:output options:0 error:nil] : nil;
  if (!output || ![next isEqual:roundTrip] || !write_atomic(path, output, &before)) return NO;
  *removed += edits;
  return YES;
}

static BOOL remove_directory(NSString *path, NSUInteger *removed) {
  if (!directory_chain(path.stringByDeletingLastPathComponent, YES)) return NO;
  struct stat info;
  if (lstat(path.fileSystemRepresentation, &info) != 0) return errno == ENOENT;
  if (!S_ISDIR(info.st_mode) || S_ISLNK(info.st_mode) || info.st_uid != getuid()) return NO;
  if (![NSFileManager.defaultManager removeItemAtPath:path error:nil]) return NO;
  if (lstat(path.fileSystemRepresentation, &info) == 0 || errno != ENOENT) return NO;
  (*removed)++;
  return YES;
}

int chatnpd_retire_browser_profiles(const char *dataPath, const char *runtime) {
  @autoreleasepool {
    int running = matching_runtime(runtime);
    if (running < 0) return retired_error("cannot verify the running application");
    if (running) return 0;
    NSString *userData = [[NSString alloc] initWithUTF8String:dataPath];
    if (!userData || ![userData.lastPathComponent isEqual:@"electron"]) return retired_error("invalid private data root");
    NSString *base = userData.stringByDeletingLastPathComponent;
    NSString *registryPath = [base stringByAppendingPathComponent:@"codex-home/browser-profiles/profiles.json"];
    BOOL missing;
    NSData *registry = read_regular(registryPath, 4 * 1024 * 1024, NULL, &missing);
    if (!registry) return missing ? 0 : retired_error("cannot read the profile registry safely");
    NSSet<NSString *> *ids = retired_ids(registry);
    if (!ids) return retired_error("invalid profile registry schema");
    if (!ids.count) return 0;
    if (!directory_chain(base, NO)) return retired_error("invalid cleanup directory");
    NSString *lockPath = [base stringByAppendingPathComponent:@".chatnpd-browser-retirement.lock"];
    retirement_lock = open(lockPath.fileSystemRepresentation, O_RDWR | O_CREAT | O_NOFOLLOW | O_CLOEXEC, 0600);
    struct stat lockInfo;
    if (retirement_lock < 0 || fstat(retirement_lock, &lockInfo) != 0 || !S_ISREG(lockInfo.st_mode) ||
        lockInfo.st_uid != getuid() || fchmod(retirement_lock, 0600) != 0) return retired_error("cannot acquire the cleanup lock");
    int locked;
    do { locked = flock(retirement_lock, LOCK_EX); } while (locked != 0 && errno == EINTR);
    if (locked != 0) return retired_error("cannot acquire the cleanup lock");
    running = matching_runtime(runtime);
    if (running < 0) return retired_error("cannot verify the running application");
    if (running) { close(retirement_lock); retirement_lock = -1; return 0; }
    registry = read_regular(registryPath, 4 * 1024 * 1024, NULL, &missing);
    ids = registry ? retired_ids(registry) : nil;
    if (!ids) return retired_error("profile registry changed during startup");

    NSMutableSet<NSString *> *safeIds = [ids mutableCopy];
    for (NSString *identifier in ids) {
      NSString *lock = [base stringByAppendingPathComponent:
        [NSString stringWithFormat:@"codex-home/browser-profiles/%@/google-chrome/SingletonLock", identifier]];
      struct stat info;
      // Chromium owns this lock while an external profile is running. A stale
      // or uncertain lock conservatively retains files for a later startup.
      if (lstat(lock.fileSystemRepresentation, &info) == 0) [safeIds removeObject:identifier];
    }
    ids = safeIds;
    NSMutableSet<NSString *> *names = [NSMutableSet set];
    for (NSString *identifier in ids) for (NSString *prefix in @[@"chatnpd-browser-profile-", @"codex-password-manager-settings-", @"codex-contact-info-settings-", @"codex-site-settings-"])
      [names addObject:[prefix stringByAppendingString:identifier]];
    NSUInteger registrationEdits = 0, directoryEdits = 0;
    if (!trim_local_state([userData stringByAppendingPathComponent:@"Local State"], names, &registrationEdits))
      return retired_error("cannot retire the native profile registration safely");
    NSArray<NSString *> *roots = @[userData, [userData stringByAppendingPathComponent:@"Default/Partitions"],
      [base stringByAppendingPathComponent:@"electron-session-chatnpd-v1/Partitions"]];
    for (NSString *root in roots) for (NSString *name in names)
      if (!remove_directory([root stringByAppendingPathComponent:name], &directoryEdits)) return retired_error("cannot retire a private profile directory safely");
    for (NSString *identifier in ids)
      if (!remove_directory([base stringByAppendingPathComponent:[@"codex-home/browser-profiles/" stringByAppendingString:identifier]], &directoryEdits))
        return retired_error("cannot retire a private record directory safely");
    if (registrationEdits || directoryEdits) fprintf(stderr, "ChatNPD: retired browser profile registration entries=%lu directories=%lu\n",
      (unsigned long)registrationEdits, (unsigned long)directoryEdits);
    return 0;
  }
}
