// Shows one page in the WebKit of this Mac, the same engine that Safari uses. For test/run.mjs, which builds and starts it.
//   swiftc webview.swift -o webview && ./webview <address> [--hidden]
// Why not Safari itself: it can only be started with an empty profile by safaridriver, and that needs a setting that is off by default.
// Nothing is kept: cookies, storage and cache are in memory only.
import AppKit
import WebKit

setvbuf( stdout, nil, _IOLBF, 0 )

let arguments = Array( CommandLine.arguments.dropFirst() )
let hidden = arguments.contains( "--hidden" )
guard let text = arguments.first( where: { $0.hasPrefix( "--" ) == false } ), let address = URL( string: text ) else { print( "Usage: webview <address> [--hidden]" ); exit( 2 ) }

final class Browser: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKScriptMessageHandler {

	let address: URL
	var window: NSWindow!, view: WKWebView!

	init( _ address: URL ) { self.address = address }

	func applicationDidFinishLaunching( _ notification: Notification ) {

		let configuration = WKWebViewConfiguration()
		configuration.websiteDataStore = .nonPersistent()

		// The same name as Safari, so that a page takes the same path as there.

		let safari = Bundle( path: "/Applications/Safari.app" )?.object( forInfoDictionaryKey: "CFBundleShortVersionString" ) as? String ?? "0"
		configuration.applicationNameForUserAgent = "Version/\( safari ) Safari/605.1.15"

		// Errors of the page end up in the terminal.

		configuration.userContentController.add( self, name: "problem" )
		let report = "addEventListener( 'error', ( e ) => webkit.messageHandlers.problem.postMessage( `${ e.message } (${ e.filename }:${ e.lineno })` ) ); addEventListener( 'unhandledrejection', ( e ) => webkit.messageHandlers.problem.postMessage( String( e.reason ) ) );"
		configuration.userContentController.addUserScript( WKUserScript( source: report, injectionTime: .atDocumentStart, forMainFrameOnly: false ) )

		// Hidden means far away from every screen. macOS would move a window with a title bar back.

		let area = hidden ? NSRect( x: -30000, y: -30000, width: 1920, height: 1080 ) : NSScreen.main?.visibleFrame ?? NSRect( x: 0, y: 0, width: 1280, height: 800 )
		window = NSWindow( contentRect: area, styleMask: hidden ? .borderless : [ .titled, .closable, .resizable ], backing: .buffered, defer: false )
		window.setFrame( area, display: true )
		window.title = "stutterscope test"
		window.isReleasedWhenClosed = false

		view = WKWebView( frame: window.contentLayoutRect, configuration: configuration )
		view.navigationDelegate = self

		// A covered window, or one behind the lock screen, would get no frames. WebKit's own tests switch this off in the same way.

		if view.responds( to: NSSelectorFromString( "_setWindowOcclusionDetectionEnabled:" ) ) { view.setValue( false, forKey: "windowOcclusionDetectionEnabled" ) }

		window.contentView = view
		window.orderFrontRegardless()
		view.load( URLRequest( url: address ) )

	}

	func applicationShouldTerminateAfterLastWindowClosed( _ application: NSApplication ) -> Bool { true }

	func userContentController( _ controller: WKUserContentController, didReceive message: WKScriptMessage ) { print( "Error in the page: \( message.body )" ) }

	func webView( _ view: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error ) { print( "The page did not open: \( error.localizedDescription )" ); exit( 1 ) }

	func webViewWebContentProcessDidTerminate( _ view: WKWebView ) { print( "The page crashed" ); exit( 1 ) }

}

// macOS slows down programs that nobody seems to look at.

let activity = ProcessInfo.processInfo.beginActivity( options: [ .userInitiated, .latencyCritical ], reason: "measuring" )
let application = NSApplication.shared, browser = Browser( address )
application.setActivationPolicy( .accessory )
application.delegate = browser
application.run()
