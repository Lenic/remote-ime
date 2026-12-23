// remote-ime 的 macOS 输入法（docs/architecture.md 第 1 节，clients/macos/README.md）。
//
//   RemoteIme                 被系统当输入法启动：连服务端、等按键
//   RemoteIme --register      安装后注册并启用输入源（install.sh 调用）
//   RemoteIme --set-server <地址>   改服务端地址（默认 ws://127.0.0.1:17321）
//   RemoteIme --set-password  在终端里输入密码，存进偏好设置（也可以在输入法菜单里“设置服务端…”）
//   RemoteIme --bar-test      量候选条各种样子的开销（BarTest.swift）

import Cocoa
import Carbon
import InputMethodKit

let bundleID = "com.github.lenic.inputmethod.RemoteIme"
let args = CommandLine.arguments

func notifyRunningInstance() {
    // 正在跑的输入法进程读的是旧的地址和密码：结束它，系统下次用到输入法时会重新启动
    let me = ProcessInfo.processInfo.processIdentifier
    for app in NSRunningApplication.runningApplications(withBundleIdentifier: bundleID) where app.processIdentifier != me {
        app.terminate()
    }
}

if args.contains("--register") {
    let url = URL(fileURLWithPath: NSHomeDirectory() + "/Library/Input Methods/RemoteIme.app")
    print("TISRegisterInputSource: \(TISRegisterInputSource(url as CFURL))")
    let filter = [kTISPropertyBundleID as String: bundleID] as CFDictionary
    if let list = TISCreateInputSourceList(filter, true)?.takeRetainedValue() as? [TISInputSource] {
        for source in list {
            print("TISEnableInputSource: \(TISEnableInputSource(source))")
        }
    }
    exit(0)
}

if let i = args.firstIndex(of: "--set-server") {
    guard i + 1 < args.count, URL(string: args[i + 1])?.scheme?.hasPrefix("ws") == true else {
        print("用法：RemoteIme --set-server ws://主机:端口")
        exit(1)
    }
    Settings.serverURL = args[i + 1]
    print("服务端地址：\(Settings.serverURL)")
    notifyRunningInstance()
    exit(0)
}

if args.contains("--set-password") {
    guard let p = getpass("\(Settings.serverURL) 的密码：") else { exit(1) }
    let pw = String(cString: p)
    guard !pw.isEmpty else {
        print("没有输入密码")
        exit(1)
    }
    Settings.passwords.set(pw, for: Settings.serverURL)
    // 等系统收下再结束，新启动的输入法才读得到
    guard UserDefaults.standard.synchronize(), Settings.password == pw else {
        print("没能存进偏好设置")
        exit(1)
    }
    print("已保存")
    notifyRunningInstance()
    exit(0)
}

if args.contains("--bar-test") { BarTest.run() }

// 先建好 NSApplication，候选条的面板要用
let app = NSApplication.shared
let connectionName = Bundle.main.object(forInfoDictionaryKey: "InputMethodConnectionName") as? String
    ?? "\(bundleID)_Connection"
let server = IMKServer(name: connectionName, bundleIdentifier: Bundle.main.bundleIdentifier ?? bundleID)
_ = server
Ime.shared.start()
app.run()
