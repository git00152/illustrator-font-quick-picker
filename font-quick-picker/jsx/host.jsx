// Font Quick Picker - host side (ExtendScript / ES3)

function fqp_esc(s) {
    return String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/[\x00-\x1f]/g, " ");
}

function fqp_count() {
    return String(app.textFonts.length);
}

// Cheap change check: the count plus the PostScript names of about 40 fonts spread evenly
// over the list, and the last one. The list is sorted, so a font swapped for another
// (same count) shifts the ones in between. "<count>|<names>"
function fqp_sig() {
    var tf = app.textFonts;
    var n = tf.length;
    var step = Math.max(1, Math.floor(n / 40));
    var a = [];
    for (var i = 0; i < n; i += step) {
        try { a.push(tf[i].name); } catch (e) { a.push("?"); }
    }
    if (n) { try { a.push(tf[n - 1].name); } catch (e2) {} }
    return n + "|" + a.join(",");
}

// Returns JSON: [["PostScriptName","Family","Style","QuickDrawName"], ...] for fonts
// start .. start+count-1 (all when omitted). The panel fetches the list in chunks so
// Illustrator is not blocked for the whole list at once.
// qdName is the localized menu name on some systems (e.g. Japanese names)
function fqp_list(start, count) {
    var tf = app.textFonts;
    var n = tf.length;
    var from = start || 0;
    var to = count ? Math.min(n, from + count) : n;
    var a = [];
    for (var i = from; i < to; i++) {
        try {
            var f = tf[i];
            var qd = "";
            try { qd = f.qdName; } catch (e2) {}
            a.push('["' + fqp_esc(f.name) + '","' + fqp_esc(f.family) + '","' + fqp_esc(f.style) + '","' + fqp_esc(qd) + '"]');
        } catch (e) {
            // skip fonts Illustrator cannot describe
        }
    }
    return "[" + a.join(",") + "]";
}

// Illustrator can silently ignore an assignment, so read it back
function fqp_setFont(range, font) {
    range.characterAttributes.textFont = font;
    try {
        return range.characterAttributes.textFont.name === font.name;
    } catch (e) {
        return true; // mixed attributes cannot be read back
    }
}

function fqp_applyItem(item, font) {
    var c = 0;
    try {
        if (item.typename === "TextFrame") {
            return fqp_setFont(item.textRange, font) ? 1 : 0;
        }
        if (item.typename === "GroupItem") {
            for (var j = 0; j < item.pageItems.length; j++) {
                c += fqp_applyItem(item.pageItems[j], font);
            }
        }
    } catch (e) {
        // locked or hidden items are skipped
    }
    return c;
}

// Returns "OK:<count>" or "ERR:<code>"
function fqp_apply(ps) {
    if (app.documents.length === 0) return "ERR:NODOC";
    var font;
    try {
        font = app.textFonts.getByName(ps);
    } catch (e) {
        return "ERR:NOFONT";
    }
    var sel = app.activeDocument.selection;
    if (sel && sel.typename === "TextRange") {
        try {
            return fqp_setFont(sel, font) ? "OK:1" : "ERR:NOTAPPLIED";
        } catch (e) {
            return "ERR:EXC " + e.message;
        }
    }
    if (!sel || sel.length === 0) return "ERR:NOSEL";
    var count = 0, hasText = false;
    for (var i = 0; i < sel.length; i++) {
        try { if (fqp_hasText(sel[i])) hasText = true; } catch (e) {}
        count += fqp_applyItem(sel[i], font);
    }
    if (count > 0) return "OK:" + count;
    return hasText ? "ERR:NOTAPPLIED" : "ERR:NOTEXT";
}

function fqp_hasText(item) {
    if (item.typename === "TextFrame") return true;
    if (item.typename === "GroupItem") {
        for (var j = 0; j < item.pageItems.length; j++) {
            if (fqp_hasText(item.pageItems[j])) return true;
        }
    }
    return false;
}

function fqp_firstFrame(item) {
    if (item.typename === "TextFrame") return item;
    if (item.typename === "GroupItem") {
        for (var j = 0; j < item.pageItems.length; j++) {
            var f = fqp_firstFrame(item.pageItems[j]);
            if (f) return f;
        }
    }
    return null;
}

// Contents of the selected text (first 200 chars, line breaks as spaces), or ""
function fqp_selText() {
    try {
        if (app.documents.length === 0) return "";
        var s = app.activeDocument.selection;
        var t = "";
        if (s && s.typename === "TextRange") t = s.contents;
        else if (s && s.length > 0) {
            for (var i = 0; i < s.length && !t; i++) {
                var f = fqp_firstFrame(s[i]);
                if (f) t = f.contents;
            }
        }
        return String(t).replace(/[\r\n\u0003]+/g, " ").substr(0, 200);
    } catch (e) {
        return "";
    }
}

// Draws `text` in each font in doc and captures it as a transparent PNG.
// Returns the number of images written.
function fqp_drawPreviews(doc, text, size, res, gray, items) {
    var done = 0;
    var ink = new RGBColor();
    ink.red = gray; ink.green = gray; ink.blue = gray;
    var opts = new ImageCaptureOptions();
    opts.antiAliasing = true;
    opts.transparency = true;
    opts.resolution = res;
    for (var i = 0; i < items.length; i++) {
        var tf = null;
        try {
            tf = doc.textFrames.add();
            tf.contents = text;
            var ca = tf.textRange.characterAttributes;
            ca.textFont = app.textFonts.getByName(items[i][0]);
            ca.size = size;
            ca.fillColor = ink;
            var b = tf.visibleBounds;   // [left, top, right, bottom]
            var png = new File(items[i][1]);
            doc.imageCapture(png, [b[0] - 2, b[1] + 2, b[2] + 2, b[3] - 2], opts);
            if (png.exists && png.length > 0) done++;
        } catch (e) {
            // font missing or capture failed: the panel shows it as unavailable
        }
        if (tf) { try { tf.remove(); } catch (e2) {} }
    }
    return done;
}

// Renders previews for fonts the panel cannot draw itself (Adobe Fonts available only
// to Adobe apps, composite fonts). items: [[postScriptName, pngPath], ...]
// res: capture resolution in ppi (72 x the panel's device pixel ratio), so the PNG is
// shown 1:1 without resampling. Returns "OK:<rendered count>".
// gray: text color 0-255, matching the panel theme (no recoloring in the panel).
//
// The temporary document has no window, so the user's document stays on screen.
// addDocumentNoUI / closeNoUI are undocumented (checked in Illustrator 31.0.1). It is
// not in app.documents, always uses the "Web" (RGB) preset, and app.redraw() is
// reported to crash Illustrator while it is open. Where it yields no image, an ordinary
// document is used: its window shows for a moment, then the previous one is re-activated.
function fqp_render(text, size, res, gray, items) {
    var oldLevel = app.userInteractionLevel;
    var doc = null, done = 0;
    app.userInteractionLevel = UserInteractionLevel.DONTDISPLAYALERTS;
    try {
        doc = app.documents.addDocumentNoUI("Web");
        done = fqp_drawPreviews(doc, text, size, res, gray, items);
    } catch (e) {}
    if (doc) { try { doc.closeNoUI(); } catch (e2) {} }
    if (!done) {
        var prev = app.documents.length ? app.activeDocument : null;
        doc = null;
        try {
            doc = app.documents.add(DocumentColorSpace.RGB, 2000, 400);
            done = fqp_drawPreviews(doc, text, size, res, gray, items);
        } catch (e3) {}
        if (doc) { try { doc.close(SaveOptions.DONOTSAVECHANGES); } catch (e4) {} }
        if (prev) { try { prev.activate(); } catch (e5) {} }
    }
    app.userInteractionLevel = oldLevel;
    return "OK:" + done;
}

// Font of the first selected text: "OK:<key>\n<PostScript name>" or "ERR:<code>".
// Text in several fonts gives the font of its first character. key identifies the
// selected text (not its font), so the panel can tell whether the selection changed.
function fqp_current() {
    if (app.documents.length === 0) return "ERR:NODOC";
    var s = app.activeDocument.selection;
    var tr = null, frame = null;
    if (s && s.typename === "TextRange") tr = s;
    else {
        if (!s || !s.length) return "ERR:NOSEL";
        for (var i = 0; i < s.length && !frame; i++) {
            try { frame = fqp_firstFrame(s[i]); } catch (e) {}
        }
        if (!frame) return "ERR:NOTEXT";
        tr = frame.textRange;
    }
    var name = "";
    try { name = tr.characters[0].characterAttributes.textFont.name; } catch (e2) {}
    if (!name) {
        // a bare text cursor or an empty text frame has no characters
        try { name = tr.characterAttributes.textFont.name; } catch (e3) {}
    }
    if (!name) return "ERR:NOFONTNAME";
    var key = "";
    try {
        key = frame ? String(frame.uuid) : tr.story.textFrames[0].uuid + ":" + tr.start;
    } catch (e4) {
        key = "font:" + name;
    }
    return "OK:" + key + "\n" + name;
}
