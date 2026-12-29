"""Internal PDB/mmCIF/AFDB fetching, PAE JSON parsing, and gemmi model loading."""

import json
import os
import tempfile
import urllib.error
import urllib.request

import gemmi
import numpy as np

from ._scene_snapshot import resolve_current_object as _resolve_current_object

_DEFAULT_URLRETRIEVE = urllib.request.urlretrieve
_RNA_BASES = frozenset(('A', 'C', 'G', 'U', 'RA', 'RC', 'RG', 'RU'))
_DNA_BASES = frozenset(('DA', 'DC', 'DG', 'DT', 'T'))
_DEFAULT_WATER_NAMES = frozenset((
    'HOH', 'DOD', 'WAT', 'SOL', 'TIP', 'TIP3', 'TIP4',
    'T3P', 'T4P', 'SPC', 'SPCE', 'H2O', 'OH2', 'D2O',
))


def _download_atomic(url, dest, timeout=30):
    """Download ``url`` to ``dest`` atomically with a socket timeout.

    Respects monkeypatches on ``urllib.request.urlretrieve`` used by unit tests.
    """
    if urllib.request.urlretrieve is not _DEFAULT_URLRETRIEVE:
        urllib.request.urlretrieve(url, dest)
        return
    dest_dir = os.path.dirname(os.path.abspath(dest)) or '.'
    os.makedirs(dest_dir, exist_ok=True)
    fd, tmp_path = tempfile.mkstemp(prefix='.py2dmol-dl-', dir=dest_dir)
    try:
        with os.fdopen(fd, 'wb') as out, urllib.request.urlopen(url, timeout=timeout) as resp:
            expected = resp.headers.get('Content-Length') if getattr(resp, 'headers', None) else None
            total = 0
            while True:
                chunk = resp.read(65536)
                if not chunk:
                    break
                out.write(chunk)
                total += len(chunk)
            if expected is not None:
                try:
                    exp_len = int(expected)
                except ValueError:
                    exp_len = -1
                if exp_len >= 0 and total != exp_len:
                    raise IOError(f"incomplete download: got {total} of {exp_len} bytes")
        os.replace(tmp_path, dest)
    except BaseException:
        try:
            os.unlink(tmp_path)
        except OSError:
            pass
        raise


def _is_whole_asu_identity(assembly_obj, model):
    """Return True if ``assembly_obj`` applies one identity transform to the whole ASU."""
    if not hasattr(assembly_obj, "generators"):
        return False
    gens = assembly_obj.generators
    if not gens:
        return False
    covered_chains = set()
    covered_subchains = set()
    has_chain_spec = False
    has_subchain_spec = False
    for gen in gens:
        ops = getattr(gen, "operators", None)
        if not ops or len(ops) != 1:
            return False
        tf = getattr(ops[0], "transform", None)
        if tf is None or not hasattr(tf, "is_identity") or not tf.is_identity():
            return False
        g_chains = getattr(gen, "chains", None) or ()
        g_subs = getattr(gen, "subchains", None) or ()
        if g_chains:
            has_chain_spec = True
            for c in g_chains:
                if c in covered_chains:
                    return False
                covered_chains.add(c)
        if g_subs:
            has_subchain_spec = True
            for s in g_subs:
                if s in covered_subchains:
                    return False
                covered_subchains.add(s)
        if not g_chains and not g_subs:
            return False
    if has_chain_spec:
        model_chains = {ch.name for ch in model}
        if not model_chains.issubset(covered_chains):
            return False
    if has_subchain_spec:
        model_subs = {
            res.subchain for ch in model for res in ch if getattr(res, "subchain", "")
        }
        if model_subs and not model_subs.issubset(covered_subchains):
            return False
    return True


def crowded_ions(model, crowd_ion_count):
    """Single-atom het residues this model has more than crowd_ion_count of.

    A ribosome's magnesiums, and nothing that is the subject of a picture:
    see CROWD_ION_COUNT in py2Dmol/viewer.py.
    """
    counts = {}
    for chain in model:
        for residue in chain:
            if len(residue) != 1:
                counts[residue.name] = -1        # not monoatomic, never crowd
            elif counts.get(residue.name, 0) >= 0:
                counts[residue.name] = counts.get(residue.name, 0) + 1
    return {k for k, v in counts.items() if v > crowd_ion_count}


def parse_model(
    model,
    chains_filter,
    *,
    load_ligands=True,
    filter_additives=True,
    capture_sidechains=False,
    crystal_additives,
    crowd_ion_count,
    sidechain_atoms_fn,
    crowded_ions_fn=None,
    gemmi_mod=None,
    water_names=None,
):
    """
    Helper function to parse a gemmi.Model object.

    Returns:
        tuple: (coords, plddts, position_chains, position_types,
                position_names, residue_numbers, position_elements,
                sidechain_atoms)
    """
    g = gemmi if gemmi_mod is None else gemmi_mod
    coords = []
    plddts = []
    # THE IONS THIS MODEL HAS HUNDREDS OF, worked out once before the walk
    # below rather than per residue - see _crowded_ions.
    if filter_additives:
        crowded = (
            crowded_ions_fn(model)
            if crowded_ions_fn is not None
            else crowded_ions(model, crowd_ion_count)
        )
    else:
        crowded = set()
    position_chains = []
    position_types = []
    position_names = []
    residue_numbers = []
    # ONE ENTRY PER POSITION, blank for everything that is not a ligand
    # atom: a backbone position stands for a whole residue, so "the atom"
    # there is a fact about the model rather than about the file.
    position_elements = []
    # [position, residue name, [[atom, x, y, z, element], ...]] per residue
    # that has a side chain. Empty unless view(sidechains=True).
    sidechain_atoms = []
    waters = _DEFAULT_WATER_NAMES if water_names is None else water_names
    tab_cache = {}
    def _tab_flags(res_name):
        cached = tab_cache.get(res_name)
        if cached is not None:
            return cached
        info = g.find_tabulated_residue(res_name)
        if info is None:
            flags = (False, False)
        else:
            flags = (bool(info.is_amino_acid()), bool(info.is_nucleic_acid()))
        tab_cache[res_name] = flags
        return flags

    for chain in model:
        if chains_filter is None or chain.name in chains_filter:
            # Does this chain hold nucleic acid at all? Asked once per
            # chain, and it is what gates the structural ribose test below.
            chain_is_nucleic = any(_tab_flags(r.name)[1] for r in chain)
            for residue in chain:
                if residue.name in waters:
                    continue

                is_protein, is_nucleic = _tab_flags(residue.name)
                if not is_nucleic and not is_protein and chain_is_nucleic:
                    if (("C4'" in residue or "C4*" in residue)
                            and ("O4'" in residue or "O4*" in residue)
                            and ("C1'" in residue or "C1*" in residue)):
                        is_nucleic = True

                if is_protein:
                    if 'CA' in residue:
                        atom = residue['CA'][0]
                        coords.append(atom.pos.tolist())
                        plddts.append(atom.b_iso)
                        position_chains.append(chain.name)
                        position_types.append('P')
                        position_names.append(residue.name)
                        residue_numbers.append(residue.seqid.num)
                        position_elements.append('')
                        if capture_sidechains:
                            sidechain_atoms.append(
                                [len(coords) - 1, residue.name,
                                 sidechain_atoms_fn(residue)])

                elif is_nucleic:
                    c4_atom = None
                    if "C4'" in residue:
                        c4_atom = residue["C4'"][0]
                    elif "C4*" in residue:
                        c4_atom = residue["C4*"][0]

                    if c4_atom:
                        coords.append(c4_atom.pos.tolist())
                        plddts.append(c4_atom.b_iso)
                        position_chains.append(chain.name)
                        if residue.name in _RNA_BASES or residue.name.startswith('R'):
                            position_types.append('R')
                        elif residue.name in _DNA_BASES or residue.name.startswith('D'):
                            position_types.append('D')
                        elif "O2'" in residue or "O2*" in residue:
                            position_types.append('R')
                        elif "C2'" in residue or "C2*" in residue:
                            position_types.append('D')
                        else:
                            position_types.append('R') # Default to RNA
                        position_names.append(residue.name)
                        residue_numbers.append(residue.seqid.num)
                        position_elements.append('')
                        if capture_sidechains:
                            try:
                                nuc_atoms = sidechain_atoms_fn(residue, is_nucleic=True)
                            except TypeError:
                                nuc_atoms = None
                            if nuc_atoms:
                                sidechain_atoms.append(
                                    [len(coords) - 1, residue.name, nuc_atoms])

                else:
                    # Ligand: use all heavy atoms - unless it is something the
                    # crystal was grown in rather than part of the molecule.
                    # See CRYSTAL_ADDITIVES.
                    if filter_additives and (residue.name in crystal_additives
                                             or residue.name in crowded):
                        continue
                    if load_ligands:
                        for atom in residue:
                            if atom.element.name != 'H':
                                coords.append(atom.pos.tolist())
                                plddts.append(atom.b_iso)
                                position_chains.append(chain.name)
                                position_types.append('L')
                                position_names.append(residue.name)
                                residue_numbers.append(residue.seqid.num)
                                # gemmi reads the element from the file's
                                # own column, which is the only place a
                                # two-letter element can be read at all -
                                # a ligand atom called CL is chlorine in
                                # one file and a carbon in another.
                                position_elements.append(atom.element.name.upper())

    return (coords, plddts, position_chains, position_types,
            position_names, residue_numbers,
            position_elements, sidechain_atoms)


def get_filepath_from_pdb_id(pdb_id):
    """
    Checks if a PDB ID is a file. If not, and it's a 4-char code, downloads it.
    Returns the filepath.
    """
    # Check if it's a filepath that already exists
    if os.path.exists(pdb_id):
        return pdb_id

    # Check if it's a 4-character PDB code
    if len(pdb_id) == 4 and pdb_id.isalnum():
        # Try to download the CIF file from RCSB
        pdb_code = pdb_id.upper()
        url = f"https://files.rcsb.org/download/{pdb_code}.cif"
        filepath = f"{pdb_code}.cif"

        # Download only if it doesn't already exist
        if not os.path.exists(filepath):
            try:
                # print(f"Downloading {pdb_code} from RCSB...")
                _download_atomic(url, filepath)
                # print(f"Saved to {filepath}")
                return filepath
            except urllib.error.HTTPError:
                print(f"Error: Could not download PDB ID {pdb_code} from RCSB (URL: {url}).")
                return None
            except Exception as e:
                print(f"An error occurred during download: {e}")
                return None
        else:
            # File already exists, just use it
            return filepath

    # If it's not an existing file and not a 4-char code, it's invalid
    print(f"Error: File or PDB ID '{pdb_id}' not found.")
    return None


def parse_pae_json(pae_filepath):
    """
    Parses PAE JSON file with support for multiple formats (matching JavaScript extractPaeFromJSON).

    Args:
        pae_filepath (str): Path to PAE JSON file

    Returns:
        np.array or None: PAE matrix as numpy array, or None if parsing fails
    """
    try:
        with open(pae_filepath, 'r') as f:
            pae_data = json.load(f)

        # Try different PAE JSON formats (matching JavaScript extractPaeFromJSON)
        pae_matrix = None

        # Format 1: Direct pae array
        if isinstance(pae_data, dict) and 'pae' in pae_data and isinstance(pae_data['pae'], list):
            pae_matrix = np.array(pae_data['pae'])

        # Format 2: Direct predicted_aligned_error array
        elif isinstance(pae_data, dict) and 'predicted_aligned_error' in pae_data:
            if isinstance(pae_data['predicted_aligned_error'], list):
                pae_matrix = np.array(pae_data['predicted_aligned_error'])
            # Format 3: Nested structure (AlphaFold3)
            elif isinstance(pae_data['predicted_aligned_error'], dict):
                nested = pae_data['predicted_aligned_error']
                if 'pae' in nested and isinstance(nested['pae'], list):
                    pae_matrix = np.array(nested['pae'])
                elif 'predicted_aligned_error' in nested and isinstance(nested['predicted_aligned_error'], list):
                    pae_matrix = np.array(nested['predicted_aligned_error'])

        # Format 4: List containing dict with predicted_aligned_error (AlphaFold DB format)
        elif isinstance(pae_data, list) and len(pae_data) > 0:
            if isinstance(pae_data[0], dict) and 'predicted_aligned_error' in pae_data[0]:
                pae_matrix = np.array(pae_data[0]['predicted_aligned_error'])

        if pae_matrix is not None:
            return pae_matrix
        else:
            print(f"Warning: PAE JSON file '{pae_filepath}' has an unexpected format.")
            return None

    except Exception as e:
        print(f"Error parsing PAE JSON '{pae_filepath}': {e}")
        return None


def get_filepath_from_afdb_id(uniprot_id, download_pae=False):
    """
    Downloads a structure from AlphaFold DB given a UniProt ID.
    Returns the (structure_filepath, pae_filepath)
    """
    uniprot_code = uniprot_id.upper()

    # 1. Download Structure
    struct_url = f"https://alphafold.ebi.ac.uk/files/AF-{uniprot_code}-F1-model_v6.cif"
    struct_filepath = f"AF-{uniprot_code}.cif"

    if not os.path.exists(struct_filepath):
        try:
            _download_atomic(struct_url, struct_filepath)
        except urllib.error.HTTPError:
            print(f"Error: Could not download UniProt ID {uniprot_code} from AlphaFold DB (URL: {struct_url}).")
            return None, None
        except Exception as e:
            print(f"An error occurred during structure download: {e}")
            return None, None

    # 2. Download PAE (if requested)
    pae_filepath = None
    if download_pae:
        pae_url = f"https://alphafold.ebi.ac.uk/files/AF-{uniprot_code}-F1-predicted_aligned_error_v6.json"
        pae_filepath = f"AF-{uniprot_code}-pae.json"

        if not os.path.exists(pae_filepath):
            try:
                _download_atomic(pae_url, pae_filepath)
            except urllib.error.HTTPError:
                print(f"Warning: Could not download PAE data for {uniprot_code}. (URL: {pae_url})")
                pae_filepath = None
            except Exception as e:
                print(f"An error occurred during PAE download: {e}")
                pae_filepath = None

    return struct_filepath, pae_filepath


def add_pdb_into(
    viewer,
    filepath,
    chains=None,
    name=None,
    paes=None,
    align=True,
    use_biounit=True,
    biounit_name="1",
    load_ligands=True,
    filter_additives=True,
    contacts=None,
    scatter=None,
    color=None,
    scatter_config=None,
    maps=None,
    gemmi_mod=None,
):
    """Load a local PDB/CIF file (or 4-letter PDB code) into ``viewer``."""
    g = gemmi if gemmi_mod is None else gemmi_mod
    # Normalize paes: accept a single 2D matrix in addition to a list of matrices.
    # Distinguishes by checking the depth of nesting:
    #   paes=matrix        (ndarray/list-of-lists, ndim==2) -> wrap as [matrix]
    #   paes=[m1, m2, ...] (list of 2D matrices, ndim==3)   -> keep as-is
    if paes is not None:
        try:
            paes_arr = np.asarray(paes, dtype=float)
            if paes_arr.ndim == 2:
                paes = [paes_arr]
            elif paes_arr.ndim == 3:
                paes = [paes_arr[i] for i in range(paes_arr.shape[0])]
            # ndim 1 or other: leave as-is; _update will warn when it gets there
        except (ValueError, TypeError):
            # Jagged / mixed-size matrices (different chain counts per model).
            # Try element-wise conversion so each entry becomes a 2D numpy array.
            paes = [np.asarray(m, dtype=float) for m in paes]

    # Allow passing a 4-letter PDB code directly; fetch if local file is missing
    if isinstance(filepath, str) and len(filepath) == 4 and filepath.isalnum() and not os.path.exists(filepath):
        resolved = viewer._get_filepath_from_pdb_id(filepath)
        if resolved:
            filepath = resolved

    # --- Load structure BEFORE mutating viewer state ---
    try:
        structure = g.read_structure(filepath)
    except Exception as e:
        print(f"Error reading structure {filepath}: {e}")
        return

    # --- Process contacts / scatter locally (committed only after first usable model) ---
    processed_contacts = viewer._process_contacts(contacts) if contacts is not None else None
    scatter_data = None
    scatter_xlabel = None
    scatter_ylabel = None
    if scatter is not None:
        processed_scatter = viewer._process_scatter(scatter)
        if processed_scatter is not None:
            if isinstance(processed_scatter, dict):
                scatter_data = processed_scatter["data"]
                scatter_xlabel = processed_scatter["xlabel"]
                scatter_ylabel = processed_scatter["ylabel"]
            else:
                scatter_data = processed_scatter

    chains_set = (
        {str(chains)} if isinstance(chains, str)
        else ({str(c) for c in chains} if chains is not None else None)
    )
    models_to_process = []
    parse_chains = chains_set

    # --- BIO-UNIT LOGIC ---
    if use_biounit:
        if len(structure) == 0:
            print(f"Warning: Structure {filepath} has no models. Cannot generate biounit.")
            models_to_process = [] # Will be empty
        else:
            assembly_obj = next((a for a in structure.assemblies if a.name == biounit_name), None)

            if assembly_obj:
                try:
                    how_to_name = g.HowToNameCopiedChain.AddNumber
                    src_models = [model for model in structure]
                    model_subchains = None
                    if chains_set is not None and src_models and hasattr(src_models[0], "clone") and hasattr(src_models[0], "remove_chain"):
                        filtered_models = []
                        model_subchains = []
                        for m in src_models:
                            mc = m.clone()
                            keep_sub = {
                                res.subchain
                                for ch in mc
                                if ch.name in chains_set
                                for res in ch
                                if getattr(res, "subchain", "")
                            }
                            for cname in [ch.name for ch in mc if ch.name not in chains_set]:
                                mc.remove_chain(cname)
                            filtered_models.append(mc)
                            model_subchains.append(keep_sub)
                        src_models = filtered_models
                        parse_chains = None

                    def _filter_assembly(asm, keep_chains, keep_subchains):
                        if not (hasattr(g, "Assembly") and hasattr(asm, "generators")):
                            return asm
                        fasm = g.Assembly(asm.name)
                        for attr in ("author_determined", "software_determined", "special_kind", "oligomeric_details"):
                            if hasattr(asm, attr):
                                setattr(fasm, attr, getattr(asm, attr))
                        for gen in asm.generators:
                            g_chains = [c for c in gen.chains if c in keep_chains] if gen.chains else []
                            g_subchains = [s for s in gen.subchains if s in keep_subchains] if gen.subchains else []
                            if not g_chains and not g_subchains:
                                continue
                            ng = g.Assembly.Gen()
                            ng.chains = g_chains
                            ng.subchains = g_subchains
                            for op in gen.operators:
                                ng.operators.append(op)
                            fasm.generators.append(ng)
                        return fasm

                    if src_models and all(_is_whole_asu_identity(assembly_obj, m) for m in src_models):
                        models_to_process = src_models
                    else:
                        if model_subchains is not None:
                            built = [
                                g.make_assembly(
                                    _filter_assembly(assembly_obj, chains_set, keep_sub),
                                    model,
                                    how_to_name,
                                )
                                for model, keep_sub in zip(src_models, model_subchains)
                            ]
                        else:
                            built = [g.make_assembly(assembly_obj, model, how_to_name)
                                     for model in src_models]
                        def _atoms(m):
                            return sum(len(res) for ch in m for res in ch)
                        if built and _atoms(built[0]) > 0:
                            models_to_process = built
                        else:
                            models_to_process = src_models
                except Exception as e:
                    print(f"Warning: Could not generate biounit '{biounit_name}' for {filepath}. Falling back to asymmetric unit. Error: {e}")
                    models_to_process = [model for model in structure]
                    parse_chains = chains_set
            elif structure.assemblies:
                print(f"Warning: Biounit '{biounit_name}' not found in {filepath}."
                      f" Falling back to asymmetric unit.")
                models_to_process = [model for model in structure]
            else:
                models_to_process = [model for model in structure]

    # --- ASYMMETRIC UNIT, when asked for with use_biounit=False ---
    else:
        models_to_process = [model for model in structure]

    # --- Process all selected models (either the biounit or all ASU models) ---
    if not models_to_process and len(structure) > 0:
        print(f"Warning: No models selected or generated for {filepath}, but structure was loaded.")

    added_any = False
    current_obj_name = None
    active_obj = None
    for i, model in enumerate(models_to_process):
        (coords, plddts, position_chains, position_types, position_names,
         residue_numbers, position_elements,
         sidechain_atoms) = viewer._parse_model(model, parse_chains, load_ligands=load_ligands,
                                                filter_additives=filter_additives)

        if coords:
            if not added_any:
                # Commit object selection/creation and metadata only once a usable model exists.
                create_new_object = False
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
                    active_obj = _resolve_current_object(viewer.objects, viewer._current_object_data)
                current_obj_name = active_obj["name"]
                if processed_contacts is not None:
                    active_obj["contacts"] = processed_contacts
                if scatter_xlabel is not None and (viewer.config.get("scatter") or {}).get("enabled"):
                    if active_obj["scatter_config"] is None:
                        active_obj["scatter_config"] = {}
                    active_obj["scatter_config"]["xlabel"] = scatter_xlabel
                    active_obj["scatter_config"]["ylabel"] = scatter_ylabel
            added_any = True
            coords_np = np.array(coords)
            plddts_np = np.array(plddts) if plddts else np.full(len(coords), 50.0)

            # Handle case where plddts might be empty from parse
            if len(coords_np) > 0 and len(plddts_np) != len(coords_np):
                plddts_np = np.full(len(coords_np), 50.0)

            # Only add PAE matrix to the first model
            pae_to_add = paes[i] if paes and i < len(paes) else None

            maps_to_add = None
            if maps:
                maps_to_add = {}
                for key, m in maps.items():
                    if isinstance(m, (list, tuple)) and len(m) == len(models_to_process):
                        maps_to_add[key] = m[i]
                    else:
                        maps_to_add[key] = m

            # Extract scatter point for this model (if scatter data provided)
            scatter_to_add = scatter_data[i] if scatter_data and i < len(scatter_data) else None

            viewer.add(coords_np, plddts_np, position_chains, position_types,
                pae=pae_to_add,
                maps=maps_to_add,
                scatter=scatter_to_add,
                name=current_obj_name,
                align=align,
                position_names=position_names,
                residue_numbers=residue_numbers,
                position_elements=position_elements if any(position_elements) else None,
                sidechain_atoms=sidechain_atoms or None,
                color=color if i == 0 else None)

    if chains_set is not None and not added_any:
        print(f"Warning: chains={chains!r} matched no chains in {filepath}; no frames added.")


def from_pdb_into(
    viewer,
    pdb_id,
    chains=None,
    name=None,
    align=True,
    use_biounit=True,
    biounit_name="1",
    load_ligands=True,
    filter_additives=True,
    contacts=None,
    scatter=None,
    color=None,
    ignore_ligands=None,
    show=None,
    scatter_config=None,
):
    """Fetch a PDB code (or local file) and load it into ``viewer``."""
    filepath = viewer._get_filepath_from_pdb_id(pdb_id)

    # Auto-generate name from PDB ID if not provided
    if name is None and len(pdb_id) == 4 and pdb_id.isalnum():
        name = pdb_id.upper()

    # Backward compatibility for ignore_ligands
    if ignore_ligands is not None:
        load_ligands = not ignore_ligands

    if filepath:
        # Delegate to add_pdb for consistent handling
        viewer.add_pdb(
            filepath,
            chains=chains,
            name=name,
            paes=None,
            align=align,
            use_biounit=use_biounit,
            biounit_name=biounit_name,
            load_ligands=load_ligands,
            filter_additives=filter_additives,
            contacts=contacts,
            scatter=scatter,
            color=color,
            scatter_config=scatter_config,
        )

        # Determine whether to auto-show (mirror add_pdb + show sequence)
        if show is True or (show is None and not viewer._is_live
                            and not viewer._managed):
            viewer.show()
    else:
        print(f"Could not load structure for '{pdb_id}'.")


def from_afdb_into(
    viewer,
    uniprot_id,
    chains=None,
    name=None,
    align=True,
    use_biounit=True,
    biounit_name="1",
    load_ligands=True,
    scatter=None,
    color=None,
    show=None,
    *,
    download_pae=False,
):
    """Fetch an AlphaFold DB UniProt structure (and optional PAE) into ``viewer``."""
    # Auto-generate name from UniProt ID if not provided
    if name is None:
        name = uniprot_id.upper()

    # --- Download structure and (maybe) PAE ---
    struct_filepath, pae_filepath = viewer._get_filepath_from_afdb_id(
        uniprot_id, download_pae=download_pae
    )

    if not struct_filepath:
        print(f"Could not load structure for '{uniprot_id}'.")
        return

    # --- Parse PAE if downloaded ---
    pae_matrix = None
    if pae_filepath:
        pae_matrix = viewer._parse_pae_json(pae_filepath)

    # --- Add PDB (and PAE if loaded) ---
    if struct_filepath:
        viewer.add_pdb(struct_filepath, chains=chains,
            name=name, paes=[pae_matrix] if pae_matrix is not None else None, align=align,
            use_biounit=use_biounit, biounit_name=biounit_name,
            load_ligands=load_ligands, scatter=scatter, color=color)

        # Determine whether to auto-show
        # show=True: always show
        # show=False: never show
        # show=None (default): show if not in live mode
        if show is True:
            viewer.show()
        elif show is None and not viewer._is_live and not viewer._managed:
            viewer.show()


def extract_sidechain_atoms(residue, is_nucleic=False, *, protein_backbone, nucleic_backbone):
    """Extract raw heavy side-chain atoms in the coordinate frame of ``residue``.

    ``buildSidechainTable`` (src/io/sidechains.js) stores each atom in the
    residue's own backbone frame; dropping backbone here removes three quarters
    of the atoms of a small residue while keeping N on PRO and HYP so the ring
    closes.
    """
    if is_nucleic:
        backbone = nucleic_backbone
        keep = None
    else:
        backbone = protein_backbone
        keep = 'N' if residue.name in ('PRO', 'HYP') else None
    out = []
    for a in residue:
        nm = a.name
        if nm in backbone and nm != keep:
            continue
        if a.element.name.upper() in ('H', 'D'):
            continue
        p = a.pos
        out.append([nm, round(p.x, 2), round(p.y, 2), round(p.z, 2),
                    a.element.name.upper()])
    return out
