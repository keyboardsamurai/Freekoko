#import <Foundation/Foundation.h>

/// `NSXMLDocument` can hand back an `NSError` that is already deallocated (try
/// `<l xmlns="h&">`). Swift retains it and crashes, so parsing asks for no error.
/// Nil for anything without a root element.
NSXMLDocument *_Nullable SafeXMLDocument(NSString *_Nonnull source, NSXMLNodeOptions options);
