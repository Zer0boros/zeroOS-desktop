import AppKit

/// Native decoration only. No service/session or execution authority.
@MainActor final class ChromePresentation {
    static let height: CGFloat = 60
    static let trafficInset: CGFloat = 100
    static let servicesInset: CGFloat = 56
    let traffic = ChromeDragView()
    let topDrag = ChromeDragView()
    private let headerDrag = ChromeDragView()
    private let buttons: [NSButton]
    private var buttonConstraints: [NSLayoutConstraint] = []
    private weak var window: NSWindow?
    init(window: NSWindow, root: NSView, services: NSButton) {
        self.window = window
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.titlebarSeparatorStyle = .none
        buttons = [NSWindow.ButtonType.closeButton, .miniaturizeButton, .zoomButton].compactMap { window.standardWindowButton($0) }
        let right = window.windowTitlebarLayoutDirection == .rightToLeft
        for view in [traffic, topDrag, headerDrag, services] { view.translatesAutoresizingMaskIntoConstraints = false; root.addSubview(view) }
        NSLayoutConstraint.activate([
            traffic.topAnchor.constraint(equalTo: root.topAnchor), traffic.widthAnchor.constraint(equalToConstant: Self.trafficInset),
            traffic.heightAnchor.constraint(equalToConstant: Self.height),
            right ? traffic.trailingAnchor.constraint(equalTo: root.trailingAnchor) : traffic.leadingAnchor.constraint(equalTo: root.leadingAnchor),
            topDrag.topAnchor.constraint(equalTo: root.topAnchor), topDrag.leadingAnchor.constraint(equalTo: root.leadingAnchor),
            topDrag.trailingAnchor.constraint(equalTo: root.trailingAnchor), topDrag.heightAnchor.constraint(equalToConstant: 8),
            // Matches the blank middle column of the native-only web header.
            headerDrag.centerXAnchor.constraint(equalTo: root.centerXAnchor),
            headerDrag.widthAnchor.constraint(equalTo: root.widthAnchor, multiplier: 0.32),
            headerDrag.topAnchor.constraint(equalTo: root.topAnchor, constant: 8),
            headerDrag.heightAnchor.constraint(equalToConstant: Self.height - 8),
            services.topAnchor.constraint(equalTo: root.topAnchor, constant: 14), services.widthAnchor.constraint(equalToConstant: 32), services.heightAnchor.constraint(equalToConstant: 32),
            right ? services.leadingAnchor.constraint(equalTo: root.leadingAnchor, constant: 12) : services.trailingAnchor.constraint(equalTo: root.trailingAnchor, constant: -12)
        ])
        for (index, button) in buttons.enumerated() {
            // Retain the actual AppKit controls and their original targets/actions, not drawn replicas.
            let size = button.frame.size
            button.translatesAutoresizingMaskIntoConstraints = false
            traffic.addSubview(button)
            let constraints = [
                button.widthAnchor.constraint(equalToConstant: max(size.width, 14)), button.heightAnchor.constraint(equalToConstant: max(size.height, 14)),
                button.centerYAnchor.constraint(equalTo: traffic.centerYAnchor),
                right ? button.trailingAnchor.constraint(equalTo: traffic.trailingAnchor, constant: -16-CGFloat(index)*22) : button.leadingAnchor.constraint(equalTo: traffic.leadingAnchor, constant: 16+CGFloat(index)*22)
            ]
            buttonConstraints.append(contentsOf: constraints)
            NSLayoutConstraint.activate(constraints)
        }
        apply(.initial)
    }
    func apply(_ preference: ThemePreference) {
        window?.appearance = NSAppearance(named: preference.mode == "light" ? .aqua : .darkAqua)
        window?.backgroundColor = preference.mode == "light"
            ? NSColor(srgbRed: 231/255, green: 235/255, blue: 241/255, alpha: 1)
            : NSColor(srgbRed: 9/255, green: 11/255, blue: 18/255, alpha: 1)
        // AppKit moves its existing traffic controls back to the titlebar on an appearance change.
        // Restore their accepted 60px placement with the same controls, targets and actions.
        for button in buttons where button.superview !== traffic { traffic.addSubview(button) }
        NSLayoutConstraint.activate(buttonConstraints.filter { !$0.isActive })
    }
    static func markerScript(window: NSWindow) -> String {
        let side = window.windowTitlebarLayoutDirection == .rightToLeft ? "right" : "left"
        // Fixed presentation marker only. No privileged JavaScript callback or additional bridge.
        return "document.addEventListener('DOMContentLoaded',function(){document.documentElement.dataset.zer0NativeChrome='\(side)';},{once:true});"
    }
}
@MainActor final class ChromeDragView: NSView {
    override var mouseDownCanMoveWindow: Bool { true }
    override func mouseDown(with event: NSEvent) { window?.performDrag(with: event) }
}
