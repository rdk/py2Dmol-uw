"""Display, HTML export, and notebook library-lending helpers for py2Dmol.view."""
import html
import os


def lend_js(key, *, encode_script_json_fn):
    """Answer askers, and announce on arrival for anyone who asked too early."""
    k = encode_script_json_fn(key, separators=None)
    return (
        "(function(){var K=" + k + ";window.__py2dmolLibKey=K;"
        "var c=new BroadcastChannel('py2dmol_lib');"
        "c.onmessage=function(e){var d=e.data||{};if(d.key!==K)return;"
        "if(d.op==='need')c.postMessage({op:'lib',key:K,src:window.__py2dmolLib});"
        "else if(d.op==='ping')c.postMessage({op:'have',key:K});};"
        "c.postMessage({op:'have',key:K});}());"
    )


def borrow_js(key, *, encode_script_json_fn):
    """Ask, take a copy - and then answer for it too.

    A single lender is a single point of failure: clear that one cell's output
    and every other viewer goes dark. A borrower that keeps what it was given
    turns one lender into as many as there are live viewers. Library sharing
    is on by default (`_share_library = True`).
    """
    k = encode_script_json_fn(key, separators=None)
    return (
        "<script>(function(){var K=" + k + ";"
        "if(typeof initializePy2DmolViewer==='function')return;"
        "var c=new BroadcastChannel('py2dmol_lib');"
        "var take=function(s){if(typeof initializePy2DmolViewer==='function')return;"
        "window.__py2dmolLib=s;window.__py2dmolLibKey=K;(0,eval)(s);};"
        "c.onmessage=function(e){var d=e.data||{};if(d.key!==K)return;"
        "if(d.op==='lib')take(d.src);"
        "else if(d.op==='have'&&!window.__py2dmolLib)c.postMessage({op:'need',key:K});"
        "else if((d.op==='need'||d.op==='ping')&&window.__py2dmolLib)"
        "c.postMessage({op:d.op==='ping'?'have':'lib',key:K,src:window.__py2dmolLib});};"
        "c.postMessage({op:'need',key:K});}());</script>\n"
    )


def lender_on_page(key, *, encode_script_json_fn):
    """Is a live frame able to lend this bundle? None when we cannot ask.

    Colab can ask via eval_js; Jupyter has no synchronous equivalent so returns
    None. Any failure returns None rather than raising so a viewer still displays.
    """
    try:
        from google.colab import output as _colab_output  # noqa: PLC0415
    except Exception:
        return None
    js = (
        "(async () => { const K = " + encode_script_json_fn(key, separators=None) + ";"
        " const c = new BroadcastChannel('py2dmol_lib');"
        " const seen = await new Promise((res) => {"
        "   const t = setTimeout(() => res(false), 300);"
        "   c.onmessage = (e) => { const d = e.data || {};"
        "     if (d.key === K && (d.op === 'have' || d.op === 'lib'))"
        "       { clearTimeout(t); res(true); } };"
        "   c.postMessage({op: 'ping', key: K}); });"
        " c.close(); return seen; })()"
    )
    try:
        return bool(_colab_output.eval_js(js, timeout_sec=5))
    except Exception:
        return None


def missing_library_js(head, *, encode_script_json_fn):
    """Emit a diagnostic banner when an external bundle failed to define the viewer."""
    if not head:
        return ''
    return (
        "<script>if(typeof initializePy2DmolViewer!=='function'){"
        "document.body.insertAdjacentHTML('afterbegin',"
        + encode_script_json_fn(
            '<p style="font:14px/1.6 system-ui,sans-serif;color:#b91c1c;'
            'margin:12px;padding:10px;border:1px solid #fca5a5;'
            'border-radius:8px;background:#fef2f2">'
            '<b>py2Dmol could not load its renderer.</b><br>'
            'This page was exported with <code>bundle=&quot;external&quot;</code> '
            'and the script it names is not reachable. The name carries the '
            'bundle&#39;s content hash, so a rebuilt library is a missing file '
            'rather than a wrong drawing: put that file beside this one, or '
            're-export the page.</p>',
            separators=None,
        )
        + ");}</script>\n"
    )


def html_escape(text):
    """Escape HTML text and attribute characters."""
    return html.escape(str(text), quote=True)


def js_single_quoted(text, *, encode_script_json_fn):
    """Return a safe single-quoted JS string literal for inline <script> blocks."""
    return "'" + encode_script_json_fn(str(text), separators=None)[1:-1].replace("'", "\\'") + "'"


def bundle_filename_for(bundle, *, share_key_fn):
    """`py2Dmol-<12 hex>.min.js` - the filename carries the content hash."""
    return 'py2Dmol-' + share_key_fn(bundle).rsplit('@', 1)[1] + '.min.js'


def to_html_impl(viewer, *, title=None, bundle='inline', encode_script_json_fn, share_key_fn, export_bundle):
    """Render a standalone HTML document without borrowing from a notebook lender."""
    if not viewer.objects:
        print("Warning: exporting a viewer with nothing added to it.")
    was_sharing, was_live = viewer._share_library, viewer._is_live
    saved_orient = viewer._orient_request
    had_orient_cfg = "orient" in viewer.config
    saved_orient_cfg = viewer.config.get("orient")
    viewer._share_library = False
    viewer._is_live = False
    try:
        if bundle == 'inline':
            body = viewer._display_viewer(static_data=viewer.objects, mark_sent=not was_live)
            head = ''
        else:
            body = viewer._display_viewer(
                static_data=viewer.objects,
                include_libs=False,
                mark_sent=not was_live,
            )
            src = bundle_filename_for(export_bundle, share_key_fn=share_key_fn) if bundle == 'external' else bundle
            head = '<script src="' + html.escape(str(src), quote=True) + '"></script>\n'
    finally:
        viewer._share_library, viewer._is_live = was_sharing, was_live
        viewer._orient_request = saved_orient
        if had_orient_cfg:
            viewer.config["orient"] = saved_orient_cfg
        else:
            viewer.config.pop("orient", None)
    name = title or (viewer.objects[0]["name"] if viewer.objects else 'py2Dmol')
    return (
        '<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n'
        '<meta name="viewport" content="width=device-width, initial-scale=1">\n'
        '<title>' + html_escape(str(name)) + '</title>\n' + head
        + '</head>\n<body style="margin:0">\n' + body
        + '\n' + missing_library_js(head, encode_script_json_fn=encode_script_json_fn)
        + '</body>\n</html>\n'
    )


def save_html_impl(viewer, filepath, *, title=None, bundle='inline', export_bundle, resource_text_fn, share_key_fn):
    """Write viewer.to_html() to filepath and emit the hashed external bundle if requested."""
    directory = os.path.dirname(os.path.abspath(filepath))
    os.makedirs(directory, exist_ok=True)
    doc = viewer.to_html(title=title, bundle=bundle)
    with open(filepath, 'w', encoding='utf-8') as fh:
        fh.write(doc)
    if bundle == 'external':
        beside = os.path.join(directory, bundle_filename_for(export_bundle, share_key_fn=share_key_fn))
        if not os.path.exists(beside):
            with open(beside, 'w', encoding='utf-8') as fh:
                fh.write(resource_text_fn(export_bundle))
    return filepath
