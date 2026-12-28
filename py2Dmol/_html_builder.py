"""HTML and script assembly helper for py2Dmol.view._display_viewer.

Extracted from py2Dmol/viewer.py; keeps resource literal scanning in viewer.py
so tests/packaging.py and tools/bundle.py continue to inspect viewer.py directly.
"""
import html
import json


def build_viewer_html(
    self,
    *,
    html_template,
    bundle_name,
    static_data,
    include_libs,
    mark_sent,
    lent_bundle,
    lent_where,
    set_lent_fn,
    plugin_sources,
    resource_text,
    share_key_fn,
    borrow_js_fn,
    lend_js_fn,
    lender_on_page_fn,
    cell_identity_fn,
    encode_script_json_fn,
    js_single_quoted_fn,
    project_static_objects_fn,
):
    _EXPORT_BUNDLE = bundle_name
    _LENT_BUNDLE = lent_bundle
    _LENT_WHERE = lent_where
    _PLUGIN_SOURCES = plugin_sources
    _resource_text = resource_text
    _share_key = share_key_fn
    _borrow_js = borrow_js_fn
    _lend_js = lend_js_fn
    _lender_on_page = lender_on_page_fn
    _cell_identity = cell_identity_fn
    _encode_script_json = encode_script_json_fn
    _js_single_quoted = js_single_quoted_fn
    _project_static_objects = project_static_objects_fn
    # html_template passed by viewer.py

    viewer_id = self.config["viewer_id"]
    vid_attr = html.escape(str(viewer_id), quote=True)
    vid_sq = _js_single_quoted(viewer_id)
    vid_dq = _encode_script_json(str(viewer_id), separators=None)
    self._display_nonce += 1
    container_id = (
        str(viewer_id)
        if self._display_nonce == 1
        else f"{viewer_id}__d{self._display_nonce}"
    )
    cid_attr = html.escape(container_id, quote=True)
    cid_dq = _encode_script_json(container_id, separators=None)

    if not getattr(self, "_heatmap_asked", False) and self._any_frame_has_map():
        self.config.setdefault("heatmap", {})["enabled"] = True
        if not getattr(self, "_slots_asked", False) and self._slots is None:
            self._slots = {"views": [], "count": 1}

    self._sync_viewer_settings_to_config(mark_sent=mark_sent)
    if self._orient_request is not None:
        self.config["orient"] = dict(self._orient_request, animate=False)
        self._orient_request = None
    else:
        self.config.pop("orient", None)

    config_script = f"""<script>
window.py2dmol_configs = window.py2dmol_configs || {{}};
window.py2dmol_configs[{vid_sq}] = {_encode_script_json(self.config, separators=None)};
</script>"""

    data_script = ""

    if static_data and isinstance(static_data, list):
        serialized_objects = _project_static_objects(static_data)
        data_json = _encode_script_json(serialized_objects, separators=(',', ':'))

        data_script = f'''<script id="static-data-{vid_attr}">
      window.py2dmol_staticData = window.py2dmol_staticData || {{}};
      window.py2dmol_staticData[{vid_sq}] = {data_json};
    </script>'''
    else:
        data_script = f'''<script id="protein-data-{vid_attr}">
      window.py2dmol_proteinData = window.py2dmol_proteinData || {{}};
      window.py2dmol_proteinData[{vid_sq}] = {{ "coords": [], "plddts": [], "chains": [], "position_types": [], "pae": null }};
    </script>'''

    # ...AND THE PLUGINS' PAYLOADS, a sibling of py2dmol_configs, read by the
    # registry in src/parts/plugins.js. Written ONLY when the viewer has
    # any: a viewer without a plugin emits the same bytes it always did.
    # Every `<` is escaped (valid in a JSON string, and the only place one
    # can be), so nothing in a payload can end or open anything in the
    # script element it sits in.
    plugin_script = ""
    if self._plugins:
        pj = _encode_script_json(self._plugins, separators=(',', ':'))
        plugin_script = (
            "<script>window.py2dmol_plugins = window.py2dmol_plugins || {};\n"
            "window.py2dmol_plugins[" + vid_sq + "] = " + pj + ";</script>")

    # Build injection scripts for config and data
    injection_scripts = config_script + "\n" + data_script
    if plugin_script:
        injection_scripts += "\n" + plugin_script

    # Inject config and data into the raw HTML template
    final_html = html_template.replace("<!-- DATA_INJECTION_POINT -->", injection_scripts)

    # ...AND THE CANVAS BOX, IN THE MARKUP. The stylesheet says 600x600 and
    # parts/viewport.js corrects it - so the page is the wrong height until
    # a script runs. Colab inserts output HTML with innerHTML, which never
    # executes a script, and sizes the output iframe from what it measures
    # in that window: a 2x2 grid of 300px viewers is 1,220px of unsized
    # markup, and the frame kept ~1,000px around a 644px page. That is the
    # white space under a grid, and it is gone on reopen because the
    # measurement happens again after the scripts have run.
    #
    # An INLINE STYLE, not a per-viewer rule: ids repeat when a page holds
    # several viewers, so a `#canvasContainer {...}` block would apply to
    # all of them. This is also what viewport.js writes, so the two agree.
    size = self.config.get("display", {}).get("size") or [400, 400]
    token = "data-py2dmol-canvas-size"
    if token not in final_html:
        raise RuntimeError(
            "viewer.html has no " + token + " on #canvasContainer - without"
            " it the canvas box is the stylesheet's 600x600 until a script"
            " runs, which is what Colab measures when it sizes the output"
            " frame")
    final_html = final_html.replace(
        token, 'style="width:{}px;height:{}px"'.format(
            int(size[0]), int(size[1])))

    # Standard div approach
    container_html = f"""
    <div id="{cid_attr}" style="position: relative; display: inline-block; line-height: 0;">
        {final_html}
    </div>
    <script>
        (function() {{
            const container = document.getElementById({cid_dq});

            function init() {{
                if (container && typeof initializePy2DmolViewer === 'function') {{
                    initializePy2DmolViewer(container, {vid_sq});
                }} else {{
                    console.error("py2dmol: Failed to initialize viewer (container or function missing).");
                }}
            }}

            if (typeof initializePy2DmolViewer === 'function') {{
                init();
            }} else {{
                // NOTHING DISPATCHES py2dmol_lib_loaded - not one line in
                // the tree - so this branch was a blank cell and silence.
                // It has never been reached, because the bundle above is
                // prepended synchronously and the branch above always
                // wins; a fallback that only runs when something has
                // already gone wrong is exactly the one that must not fail
                // quietly. Poll, briefly, and then SAY SO.
                var tries = 0;
                var t = setInterval(function () {{
                    if (typeof initializePy2DmolViewer === 'function') {{
                        clearInterval(t); init();
                    }} else if (++tries > 100) {{
                        clearInterval(t);
                        // SAY IT WHERE IT CAN BE SEEN. An empty box is
                        // indistinguishable from a structure that failed to
                        // parse, and the likely cause is specific and
                        // fixable: the cell that carries the library was
                        // cleared or removed, so nothing on the page has
                        // it to lend. Naming a flag here would be worse
                        // than saying nothing - there is not one.
                        var msg = "py2Dmol: the viewer library never"
                            + " loaded. Re-run the first cell in this"
                            + " notebook that created a viewer - it is the"
                            + " one carrying the library, and the others"
                            + " borrow it from there.";
                        console.error(msg);
                        if (container) {{
                            var p = document.createElement('div');
                            p.style.cssText = 'padding:8px;font:12px/1.5'
                                + ' ui-monospace,Menlo,monospace;color:#a11;'
                                + 'border:1px solid #e0b4b4;border-radius:6px;'
                                + 'background:#fdf4f4';
                            p.textContent = msg;
                            container.appendChild(p);
                        }}
                    }}
                }}, 20);
            }}
        }})();
    </script>
    """ # Inject JS: always use inline package scripts (offline mode)
    # ...AND THE PLUGINS' OWN JAVASCRIPT, one <script> for each plugin this
    # viewer carries a payload for, in every bundle mode. It is written
    # BEFORE the library below is prepended, so on the page it comes after
    # an inline library and before nothing - and the borrowed library of a
    # later notebook cell arrives after it. Either order works: see
    # register_plugin for the boilerplate a plugin uses to not care.
    # register_plugin refused `</script` and `<!--`, so the source is
    # inlined verbatim.
    for _pname in self._plugins:
        if _pname in _PLUGIN_SOURCES:
            container_html = ('<script data-py2dmol-plugin="' + _pname + '">'
                              + _PLUGIN_SOURCES[_pname][0] + '</script>\n'
                              + container_html)
    # the page now holds every payload and every source written above
    if mark_sent:
        self._publisher.mark_plugins_sent(self._plugins, _PLUGIN_SOURCES)
    # Only include library scripts if requested (grid optimization)
    if include_libs:
        # ONE BUNDLE, NOT FIFTEEN SCRIPTS.
        #
        # The renderer is split across a dozen source files so it can be
        # read; a notebook cell should not pay for that. tools/bundle.py
        # concatenates the 'notebook' target in load order and minifies it
        # once, which also retires the whole prepend-order hazard - inside a
        # bundle the order is fixed at build time and cannot be got wrong by
        # adding a read in the wrong place.
        #
        # What is in it: the renderer core and its parts, the cartoon
        # geometry, BOTH painters, and the PAE and scatter panels.
        #
        # There were three notebook builds - GPU, 2D, and a tube-only one
        # without the cartoon geometry - because this library is inlined
        # into the .ipynb once per show() cell, so every kilobyte was paid
        # again for every viewer. Sharing pays it once for the document
        # instead, which removes the reason for all three.
        #
        # The second painter costs 26 KB and gives back everything that was
        # traded for it: `gpu` is a runtime setting again rather than a
        # choice of file (see useGPU in core/mol.js, which takes
        # config.rendering.gpu when BOTH painters are present), a machine
        # with no WebGL2 has something to fall back on, and the cartoon can
        # export a vector - which needs the 2D painter, because a raster
        # has none to give.
        bundle = _EXPORT_BUNDLE
        # SHARE IT, IF ASKED, AND IF SOMEONE ELSE ALREADY CARRIES IT.
        #
        # The first viewer of a session writes the library and offers it on
        # a channel; every later one writes a two-line request instead. The
        # bootstrap below already waits for initializePy2DmolViewer to
        # appear before it starts, so a borrower needs nothing more than to
        # make it appear.
        # see _share_key.
        share_key = _share_key(bundle)
        seen = _lender_on_page(share_key) if self._share_library else None
        # ...AND NOT FROM AN OUTPUT THIS EXECUTION IS ABOUT TO REPLACE.
        # See _LENT_WHERE: same cell, later run, so the lend is on its way
        # out and borrowing from it leaves the page with no library at all.
        here = _cell_identity()
        overwriting = (_LENT_WHERE is not None and here is not None
                       and here[0] == _LENT_WHERE[0]
                       and here[1] != _LENT_WHERE[1])
        can_borrow = ((seen is True) or (_LENT_BUNDLE == share_key)) \
            and not overwriting
        if self._share_library and can_borrow:
            container_html = _borrow_js(share_key) + container_html
        elif self._share_library:
            set_lent_fn(share_key, here)
            # AS A JSON STRING, NOT AS SCRIPT TEXT. The lender has to hand
            # the source on, and reading it back out of its own <script>
            # element does not work: the bundle contains the text "<script"
            # once, which puts the HTML parser into script data double
            # escaped, and the element then reads back as 196 KB of 429 -
            # an eval that fails with a SyntaxError saying nothing about
            # why. Escaping that one sequence inside the JSON literal
            # removes the hazard for a handful of bytes.
            src = json.dumps(_resource_text(bundle))
            for bad in ('<script', '</script', '<!--'):
                src = src.replace(bad, bad.replace('<', '\\u003c'))
            container_html = (
                '<script>window.__py2dmolLib=' + src + ';'
                '(0,eval)(window.__py2dmolLib);' + _lend_js(share_key)
                + '</script>\n' + container_html)
        else:
            container_html = (f'<script>{_resource_text(bundle)}</script>\n'
                              + container_html)

    return container_html
