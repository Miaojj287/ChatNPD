import AppKit
import ApplicationServices

func attribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
    var value: CFTypeRef?
    return AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success ? value : nil
}

guard CommandLine.arguments.count == 2,
      let pid = Int32(CommandLine.arguments[1]),
      let application = NSRunningApplication(processIdentifier: pid),
      application.bundleIdentifier == "com.miaoyijun.chatnpd",
      application.executableURL?.path == "/Users/miaoyijun/Downloads/Paper&Project/ChatNPD/ChatNPD.app/Contents/MacOS/Electron"
else { exit(2) }

let locked = NSWorkspace.shared.frontmostApplication?.bundleIdentifier == "com.apple.loginwindow"
let trusted = AXIsProcessTrusted()
var menuItems = 0, sheets = 0, nativeDialogs = 0, printPanels = 0, readFailures = 0
var truncated = false
if trusted && !locked {
    let root = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(root, 1)
    var pending = [root], seen: [AXUIElement] = []
    while !pending.isEmpty && seen.count < 2500 {
        let element = pending.removeFirst()
        if seen.contains(where: { CFEqual($0, element) }) { continue }
        seen.append(element)
        guard let role = attribute(element, kAXRoleAttribute) as? String else {
            readFailures += 1
            continue
        }
        // Never inspect page text, text fields, or the ordinary menu bar.
        if ["AXWebArea", "AXMenuBar", "AXTextField", "AXTextArea", "AXSecureTextField"].contains(role) { continue }
        if role == "AXMenuItem" { menuItems += 1 }
        if role == "AXSheet" { sheets += 1 }
        if role == "AXWindow" {
            let subrole = attribute(element, kAXSubroleAttribute) as? String ?? ""
            if subrole == "AXDialog" || subrole == "AXSystemDialog" { nativeDialogs += 1 }
            let title = attribute(element, kAXTitleAttribute) as? String ?? ""
            if title == "打印" || title == "Print" { printPanels += 1 }
        }
        pending += attribute(element, kAXChildrenAttribute) as? [AXUIElement] ?? []
    }
    truncated = !pending.isEmpty
}

let result: [String: Any] = [
    "pid": pid, "exactApp": true, "screenLocked": locked,
    "nativeReadAvailable": trusted && !locked,
    "openContextMenuItems": menuItems, "nativeSheets": sheets,
    "nativeDialogs": nativeDialogs, "printPanels": printPanels,
    "readFailures": readFailures, "truncated": truncated,
    "credentialOrPageValuesRead": false, "windowActivated": false,
]
FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: result, options: .sortedKeys))
