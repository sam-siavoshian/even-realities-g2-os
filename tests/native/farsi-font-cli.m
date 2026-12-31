// The production Core Text renderer as a command, for tests/helpers/native-fonts.cjs.
#import <Foundation/Foundation.h>
#import "FaceclawFontRenderer.h"
#import <FaceclawKit/FaceclawKit.h>
@implementation FaceclawKitIosColorGlyph
+ (instancetype)shared { return nil; } // Shades emoji on the phone; here they stay blank.
- (NSData *)shadeRgba:(NSData *)raster { return raster; }
@end
int main(int argc, char **argv) { @autoreleasepool {
    if (argc != 5) return 1;
    NSString *what = @(argv[1]), *path = @(argv[2]), *text = @(argv[4]);
    double size = atof(argv[3]);
    NSData *out = [what isEqual:@"cell"] ? [FaceclawFontRenderer renderGlyphCell:path size:size codePoint:text.integerValue gamma:1]
        : [([what isEqual:@"metrics"] ? [FaceclawFontRenderer getFontMetrics:path size:size]
            : [NSString stringWithFormat:@"%.6f", [FaceclawFontRenderer measureTextExact:path text:text size:size]]) dataUsingEncoding:NSUTF8StringEncoding];
    fwrite(out.bytes, 1, out.length, stdout);
} return 0; }
