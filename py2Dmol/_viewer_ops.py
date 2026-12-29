"""Frame addition, batch slicing, and per-object selector/state helpers for py2Dmol.view."""
import math
import numpy as np


STYLE_ALIASES = {
    "tube": ("tube", None),
    "cartoon": ("cartoon", "richardson"),
    "richardson": ("cartoon", "richardson"),
    "ribbon": ("cartoon", "ribbon"),
    "3d": ("cartoon", "3d"),
}


def normalize_view_init_layout(heatmap, pae, heatmap_size, pae_size, scatter_size, slots):
    """Fold legacy pae aliases, handle heatmap='tab', and normalize panel sizes/slots."""
    if pae is not None:
        heatmap = pae
    if pae_size is not None:
        heatmap_size = pae_size
    heatmap_asked = heatmap is not None or pae is not None
    slots_asked = slots is not None
    tabbed = False
    for _name, _v in (("heatmap", heatmap), ("pae", pae)):
        if isinstance(_v, str):
            if _v.lower() not in ("tab", "tabs"):
                raise ValueError(
                    f'{_name} takes True, False, or "tab" for one box with'
                    f' the panel on a tab - not {_v!r}')
            tabbed = True
    if tabbed:
        heatmap = True
    if slots is None:
        slots = 1 if tabbed else 2

    if isinstance(heatmap_size, (tuple, list)) and len(heatmap_size) > 0:
        heatmap_size = int(heatmap_size[0])
    else:
        heatmap_size = int(heatmap_size)

    if isinstance(scatter_size, (tuple, list)) and len(scatter_size) > 0:
        scatter_size = int(scatter_size[0])
    else:
        scatter_size = int(scatter_size)

    return heatmap, heatmap_size, scatter_size, slots, heatmap_asked, slots_asked


def validate_viewer_scalars(
    *, detail, fade, pencil, sheet_flat, thickness, smooth, highlight,
    outline_tint, ss_palette, base_plates, bg, auto_dispose, auto_dispose_grace_ms,
):
    """Validate and clamp scalar rendering/lifecycle arguments for view.__init__."""
    detail = min(8, max(2, int(round(float(detail)))))
    fade = float(fade)
    if not 0.0 <= fade <= 1.0:
        raise ValueError("fade must be between 0.0 (off) and 1.0 (far side fully faded).")
    pencil = max(0.0, min(1.0, float(pencil)))
    sheet_flat = max(0.0, min(1.0, float(sheet_flat)))
    thickness = float(thickness)
    if thickness < 0:
        raise ValueError("thickness must be >= 0 (0 draws flat single-sheet ribbons).")
    smooth = bool(smooth)
    highlight = float(highlight)
    if highlight < 0:
        raise ValueError("highlight must be >= 0 (0 = no brightening above the base color).")
    outline_tint = float(outline_tint)
    if not 0.0 <= outline_tint <= 1.0:
        raise ValueError("outline_tint must be between 0.0 (black) and 1.0 (element color).")
    if ss_palette is not None and ss_palette not in ("pymol", "jmol"):
        raise ValueError(
            f'Invalid ss_palette "{ss_palette}" - expected "pymol" or "jmol".')
    if base_plates is not None:
        base_plates = bool(base_plates)
    if bg not in ("white", "black"):
        raise ValueError(f'Invalid bg "{bg}" - expected "white" or "black".')
    if auto_dispose is not None:
        auto_dispose = bool(auto_dispose)
    if auto_dispose_grace_ms is not None:
        if isinstance(auto_dispose_grace_ms, bool):
            raise ValueError("auto_dispose_grace_ms must be a finite number >= 0.")
        try:
            _grace = float(auto_dispose_grace_ms)
        except (TypeError, ValueError):
            raise ValueError("auto_dispose_grace_ms must be a finite number >= 0.") from None
        if not math.isfinite(_grace) or _grace < 0:
            raise ValueError("auto_dispose_grace_ms must be a finite number >= 0.")
        auto_dispose_grace_ms = int(_grace) if _grace.is_integer() else _grace
    return (
        detail, fade, pencil, sheet_flat, thickness, smooth, highlight,
        outline_tint, base_plates, auto_dispose, auto_dispose_grace_ms,
    )


def _detect_batch_coords(coords):
    if isinstance(coords, np.ndarray) and coords.ndim == 3:
        return coords.shape[0], coords
    if isinstance(coords, (list, tuple)) and len(coords) > 0:
        try:
            arr = np.asarray(coords)
            if arr.ndim == 3:
                return arr.shape[0], arr
        except Exception:
            pass
    return None, None


def _slice_pos(feature, idx, batch_size):
    if feature is None:
        return None
    if isinstance(feature, np.ndarray):
        return feature[idx] if feature.ndim >= 2 and feature.shape[0] == batch_size else feature
    if isinstance(feature, (list, tuple)) and len(feature) == batch_size:
        if any(isinstance(x, (list, tuple, np.ndarray)) for x in feature):
            return feature[idx]
    return feature


def _slice_mat(feature, idx, batch_size):
    if feature is None:
        return None
    if isinstance(feature, np.ndarray):
        return feature[idx] if feature.ndim >= 3 and feature.shape[0] == batch_size else feature
    if isinstance(feature, (list, tuple)) and len(feature) == batch_size:
        non_none = [x for x in feature if x is not None]
        if non_none and all(
            isinstance(x, dict)
            or (isinstance(x, np.ndarray) and x.ndim == 2)
            or (
                isinstance(x, (list, tuple))
                and (len(x) == 0 or isinstance(x[0], (list, tuple, np.ndarray)))
            )
            for x in non_none
        ):
            return feature[idx]
    return feature


def _slice_scatter(feature, idx, batch_size):
    if feature is None:
        return None
    if isinstance(feature, np.ndarray):
        return feature[idx] if feature.ndim >= 2 and feature.shape[0] == batch_size else feature
    if isinstance(feature, (list, tuple)) and len(feature) == batch_size:
        if any(isinstance(x, (list, tuple, dict, np.ndarray)) for x in feature):
            return feature[idx]
    return feature


def _slice_sidechains(feature, idx, batch_size):
    if feature is None:
        return None
    if isinstance(feature, (list, tuple)) and len(feature) == batch_size:
        non_none = [x for x in feature if x is not None]
        if non_none and all(
            isinstance(x, (list, tuple))
            and (len(x) == 0 or isinstance(x[0], (list, tuple)))
            for x in non_none
        ):
            return feature[idx]
    return feature


def add_frame_impl(
    viewer, coords, *, plddts, chains, position_types, pae, scatter, name, align,
    position_names, residue_numbers, atom_types, contacts, bonds, color,
    scatter_config, allow_reflection, position_elements, sidechain_atoms, maps,
    normalize_frame_input_fn, encode_script_json_fn, resolve_current_object_fn,
):
    """Append one frame or a batch of frames to viewer."""
    with viewer._publisher._lock:
        batch_size, coords_batch = _detect_batch_coords(coords)
        if batch_size is not None and batch_size > 0:
            live_before = viewer._is_live
            if live_before:
                viewer._is_live = False
            try:
                for i in range(batch_size):
                    viewer.add(
                        coords_batch[i],
                        _slice_pos(plddts, i, batch_size),
                        _slice_pos(chains, i, batch_size),
                        _slice_pos(position_types, i, batch_size),
                        pae=_slice_mat(pae, i, batch_size),
                        maps=({k: _slice_mat(v, i, batch_size) for k, v in maps.items()} if maps else None),
                        scatter=_slice_scatter(scatter, i, batch_size),
                        name=name,
                        align=align,
                        position_names=_slice_pos(position_names, i, batch_size),
                        residue_numbers=_slice_pos(residue_numbers, i, batch_size),
                        atom_types=_slice_pos(atom_types, i, batch_size),
                        position_elements=_slice_pos(position_elements, i, batch_size),
                        sidechain_atoms=_slice_sidechains(sidechain_atoms, i, batch_size),
                        contacts=contacts,
                        bonds=bonds,
                        color=color,
                        scatter_config=scatter_config,
                        allow_reflection=allow_reflection,
                    )
            finally:
                if live_before:
                    viewer._is_live = True
            if live_before:
                viewer._send_incremental_update()
            return

        data_dict, state_attrs = normalize_frame_input_fn(
            coords,
            plddts=plddts,
            chains=chains,
            position_types=position_types,
            pae=pae,
            scatter=scatter,
            align=align,
            position_names=position_names,
            residue_numbers=residue_numbers,
            atom_types=atom_types,
            allow_reflection=allow_reflection,
            position_elements=position_elements,
            sidechain_atoms=sidechain_atoms,
            maps=maps,
            color=color,
            name=None,
            config=viewer.config,
        )
        processed_contacts = viewer._process_contacts(contacts) if contacts is not None else None
        processed_bonds = viewer._process_bonds(bonds) if bonds is not None else None
        validated_config = None
        if scatter_config is not None and isinstance(scatter_config, dict):
            validated_config = {}
            if "xlabel" in scatter_config:
                validated_config["xlabel"] = str(scatter_config["xlabel"])
            if "ylabel" in scatter_config:
                validated_config["ylabel"] = str(scatter_config["ylabel"])
            if "xlim" in scatter_config:
                xlim = scatter_config["xlim"]
                if isinstance(xlim, (list, tuple)) and len(xlim) == 2:
                    validated_config["xlim"] = [float(xlim[0]), float(xlim[1])]
            if "ylim" in scatter_config:
                ylim = scatter_config["ylim"]
                if isinstance(ylim, (list, tuple)) and len(ylim) == 2:
                    validated_config["ylim"] = [float(ylim[0]), float(ylim[1])]

        if "color" in data_dict:
            encode_script_json_fn(data_dict["color"])
        if "maps" in data_dict:
            for m_entry in data_dict["maps"].values():
                if isinstance(m_entry, dict):
                    extra = {
                        k: v for k, v in m_entry.items()
                        if k not in ("data", "n", "vmin", "vmax")
                    }
                    if extra:
                        encode_script_json_fn(extra)
        if processed_contacts is not None:
            encode_script_json_fn(processed_contacts)
        if processed_bonds is not None:
            encode_script_json_fn(processed_bonds)
        if validated_config is not None:
            encode_script_json_fn(validated_config)

        create_new_object = False
        active_obj = None
        if name is not None:
            target_obj = viewer._find_object_by_name(name)
            if target_obj is not None:
                if viewer._current_object_data is not target_obj["frames"]:
                    viewer._center = None
                    viewer._overlay_center_acc = None
                viewer._current_object_data = target_obj["frames"]
                active_obj = target_obj
            elif viewer.objects and viewer.objects[-1]["name"] != name:
                create_new_object = True
        elif not viewer.objects:
            create_new_object = True

        if create_new_object or not viewer.objects:
            viewer.new_obj(name, scatter_config=scatter_config)
            active_obj = viewer.objects[-1]
        elif active_obj is None:
            active_obj = resolve_current_object_fn(viewer.objects, viewer._current_object_data)

        is_first_frame = len(viewer._current_object_data) == 0 if viewer._current_object_data is not None else False
        viewer._apply_frame_state(state_attrs)

        next_overlay_acc = None
        if is_first_frame:
            if viewer._center is not None and active_obj is not None:
                active_obj["center"] = viewer._center.tolist()
        else:
            if (viewer.config.get("overlay") or {}).get("enabled") and active_obj is not None:
                acc = viewer._overlay_center_acc
                n_prev = len(viewer._current_object_data)
                if acc is not None and acc[0] is viewer._current_object_data and acc[1] == n_prev:
                    prev_count, prev_sum = acc[2], acc[3]
                else:
                    prev_count = 0
                    prev_sum = np.zeros(3, dtype=np.float64)
                    for frame in viewer._current_object_data:
                        fc = np.asarray(frame["coords"], dtype=np.float64)
                        prev_count += fc.shape[0]
                        prev_sum += fc.sum(axis=0)
                cur_count = int(viewer._coords.shape[0])
                updated_center = (prev_sum + viewer._coords.sum(axis=0)) / (prev_count + cur_count)
                viewer._center = updated_center
                active_obj["center"] = updated_center.tolist()
                rc = np.asarray(data_dict["coords"], dtype=np.float64)
                next_overlay_acc = (
                    viewer._current_object_data,
                    n_prev + 1,
                    prev_count + int(rc.shape[0]),
                    prev_sum + rc.sum(axis=0),
                )

        viewer._current_object_data.append(data_dict)
        if next_overlay_acc is not None:
            viewer._overlay_center_acc = next_overlay_acc

        if processed_contacts is not None and active_obj is not None:
            active_obj["contacts"] = processed_contacts
        if processed_bonds is not None and active_obj is not None:
            active_obj["bonds"] = processed_bonds
        if validated_config is not None and is_first_frame and active_obj is not None:
            existing_config = active_obj.get("scatter_config") or {}
            active_obj["scatter_config"] = {**existing_config, **validated_config}

        if viewer._is_live:
            viewer._send_incremental_update()


def replace_frame_impl(
    viewer, coords, *, plddts, chains, position_types, pae, scatter, name, align,
    position_names, residue_numbers, atom_types, contacts, bonds, color,
    scatter_config, allow_reflection, position_elements, sidechain_atoms, maps,
    normalize_frame_input_fn, encode_script_json_fn,
):
    """Replace the last frame of an object in streaming mode (appending if empty)."""
    with viewer._publisher._lock:
        if name is None:
            name = viewer.objects[-1]["name"] if viewer.objects else "0"

        frame_data, state_attrs = normalize_frame_input_fn(
            coords,
            plddts=plddts,
            chains=chains,
            position_types=position_types,
            pae=pae,
            scatter=scatter,
            align=align,
            position_names=position_names,
            residue_numbers=residue_numbers,
            atom_types=atom_types,
            allow_reflection=allow_reflection,
            position_elements=position_elements,
            sidechain_atoms=sidechain_atoms,
            maps=maps,
            color=color,
            name=None,
            config=viewer.config,
        )
        frame_data.pop("name", None)
        encode_script_json_fn(frame_data)

        if not viewer._is_live:
            viewer.show()

        target_obj = viewer._find_object_by_name(name)
        if target_obj is None:
            viewer.new_obj(name, scatter_config=scatter_config)
            target_obj = viewer.objects[-1]

        meta_updates = {}
        if scatter_config is not None and isinstance(scatter_config, dict):
            existing_cfg = target_obj.get("scatter_config") or {}
            meta_updates["scatter_config"] = {**existing_cfg, **scatter_config}
        if contacts is not None:
            processed_contacts = viewer._process_contacts(contacts)
            meta_updates["contacts"] = processed_contacts or target_obj.get("contacts")
        if bonds is not None:
            processed_bonds = viewer._process_bonds(bonds)
            meta_updates["bonds"] = processed_bonds or target_obj.get("bonds")
        if color is not None and "color" in frame_data:
            meta_updates["color"] = frame_data["color"]

        meta = {}
        for meta_key in ("contacts", "bonds", "scatter_config", "color"):
            val = meta_updates[meta_key] if meta_key in meta_updates else target_obj.get(meta_key)
            if val is not None:
                meta[meta_key] = val

        viewer._apply_frame_state(state_attrs)

        op = viewer._publisher.publish_replace_last(
            viewer,
            name,
            target_obj,
            frame_data,
            meta,
            mutate_target=True,
            meta_updates=meta_updates,
            emit_fn=viewer._emit_publish_op,
        )
        if op is None:
            for meta_key, val in meta_updates.items():
                target_obj[meta_key] = val
            frames = target_obj["frames"]
            if frames:
                frames[-1] = frame_data
            else:
                frames.append(frame_data)
            viewer._sent_frame_count[name] = len(frames)


def set_frame_policy_impl(viewer, policy, name=None):
    allowed = ("hold", "loop", "stretch")
    p = str(policy).lower() if policy is not None else "hold"
    if p not in allowed:
        raise ValueError(
            f'Invalid frame policy "{policy}" - expected one of '
            + ", ".join(allowed) + ".")
    if not viewer.objects:
        print("Error: No objects loaded. Cannot set frame policy.")
        return
    target_obj = viewer.objects[-1] if name is None else next(
        (o for o in viewer.objects if o.get("name") == name), None)
    if target_obj is None:
        print(f'Error: Object "{name}" not found.')
        return
    target_obj["frame_policy"] = p
    if viewer._is_live:
        viewer._send_incremental_update()


def set_sse_impl(viewer, sse, name=None, chain=None, position=None):
    if sse is not None:
        sse = str(sse).upper()
        if sse not in ("H", "E", "C"):
            raise ValueError(
                f'Invalid sse "{sse}" - expected "H", "E", "C" or None.')
    if not viewer.objects:
        print("Error: No objects loaded. Cannot set secondary structure.")
        return
    target_obj = viewer.objects[-1] if name is None else next(
        (o for o in viewer.objects if o.get("name") == name), None)
    if target_obj is None:
        print(f'Error: Object "{name}" not found.')
        return
    target_obj, indices = viewer._positions_on_object(
        "set_sse", name, chain, position, target_obj)
    if target_obj is None:
        return
    current = dict(target_obj.get("sse") or {})
    for i in indices:
        if sse is None:
            current.pop(i, None)
            current.pop(str(i), None)
        else:
            current[i] = sse
    target_obj["sse"] = current or None
    if viewer._is_live:
        viewer._send_incremental_update()


def set_basepairs_impl(viewer, pairs, name=None):
    if not viewer.objects:
        print("Error: No objects loaded. Cannot set base pairing.")
        return
    target_obj = viewer.objects[-1] if name is None else next(
        (o for o in viewer.objects if o.get("name") == name), None)
    if target_obj is None:
        print(f'Error: Object "{name}" not found.')
        return
    if pairs is None:
        target_obj["pairs"] = None
    elif isinstance(pairs, dict):
        current = {}
        for k, v in pairs.items():
            ik, iv = int(k), int(v)
            current[ik] = iv
            current[iv] = ik
        target_obj["pairs"] = current or None
    elif isinstance(pairs, (list, tuple)):
        current = {}
        for item in pairs:
            if isinstance(item, (list, tuple)) and len(item) == 2:
                ik, iv = int(item[0]), int(item[1])
                current[ik] = iv
                current[iv] = ik
            else:
                raise ValueError(f"Expected (pos1, pos2) pair, got {item}")
        target_obj["pairs"] = current or None
    else:
        raise TypeError("pairs must be a dict, list of tuples, or None")
    if viewer._is_live:
        viewer._send_incremental_update()


def set_opacity_impl(viewer, opacity, name=None, chain=None, position=None):
    try:
        alpha = float(opacity)
    except (TypeError, ValueError):
        raise ValueError(f"opacity must be a number in 0..1 - got {opacity!r}")
    if not (0.0 <= alpha <= 1.0):
        raise ValueError(f"opacity must be in 0..1 - got {alpha}")
    target_obj, indices = viewer._positions_on_object(
        "set_opacity", name, chain, position)
    if target_obj is None:
        return
    current = dict(target_obj.get("opacity") or {})
    for i in indices:
        if alpha >= 1.0:
            current.pop(i, None)
            current.pop(str(i), None)
        else:
            current[i] = alpha
    target_obj["opacity"] = current or None
    if viewer._is_live:
        viewer._send_incremental_update()
