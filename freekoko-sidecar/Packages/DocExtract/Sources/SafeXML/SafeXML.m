#import "SafeXML.h"

NSXMLDocument *SafeXMLDocument(NSString *source, NSXMLNodeOptions options) {
    NSXMLDocument *document;
    if (options & NSXMLDocumentTidyHTML) {
        // From a string, not data: there tidy guesses the encoding and silently
        // drops non-ASCII characters, and an XML declaration switches it off.
        document = [[NSXMLDocument alloc] initWithXMLString:source options:options error:NULL];
    } else {
        NSData *data = [source dataUsingEncoding:NSUTF8StringEncoding];
        // Every error `NSXMLDocument` meets costs it a copy of the rest of the file:
        // 8 KB of "<!--" take 200 MB. So it gets only what is well-formed.
        BOOL valid = data && [[[NSXMLParser alloc] initWithData:data] parse];
        document = valid ? [[NSXMLDocument alloc] initWithData:data options:options error:NULL] : nil;
    }
    return document.rootElement ? document : nil;
}
