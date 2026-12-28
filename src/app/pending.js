// ============================================================================
// src/app/pending.js
// ------------------
// AI Context: Pending object parsing, merging, and application to the
// renderer. Split out of src/app/main.js (column-zero globals; called by
// src/app/fetch.js and src/app/upload.js).
// ============================================================================

async function buildPendingObject(text, name, paeData, targetObjectName, tempBatch, chainFilter) {
    let models;
    let modresMap = null;
    let chemCompMap = null;
    let cachedLoops = null;
    let conectMap = null;
    let structConn = null;
    let chemCompBondMap = null;

    try {
        const wantBU = !!(window.viewerConfig && window.viewerConfig.ui?.biounit);
        const isBCIF = typeof isBinaryCifInput === 'function' && isBinaryCifInput(text);
        const isCIF = isBCIF || /^\s*data_/m.test(text) || /_atom_site\./.test(text);


        // Parse all models first
        let parseResult;

        if (isBCIF) {
            setStage('Reading BinaryCIF');
            await yieldToBrowser();
            const bcifBytes = (typeof isGzipBinaryInput === 'function' && isGzipBinaryInput(text))
                ? await decompressGzipBinaryAsync(text)
                : text;
            parseResult = parseBcif(bcifBytes, wantBU);
            models = parseResult.models;
            cachedLoops = parseResult.loops;
            chemCompMap = parseResult.chemCompMap;
            structConn = parseResult.structConn;
            chemCompBondMap = parseResult.chemCompBondMap;
        } else if (isCIF) {
            setStage('Reading metadata');
            await yieldToBrowser();
            setStage('Reading atoms');
            parseResult = await parseCIFAsync(text);
            models = parseResult.models;
            cachedLoops = parseResult.loops;
            chemCompMap = parseResult.chemCompMap;
            structConn = parseResult.structConn;
            chemCompBondMap = parseResult.chemCompBondMap;
        } else {
            parseResult = parsePDB(text);
            models = parseResult.models;
            modresMap = parseResult.modresMap;
            conectMap = parseResult.conectMap;
            // ...and SSBOND, which parsePDB shapes as struct_conn disulf rows
            // so both formats resolve by the same rule downstream.
            structConn = parseResult.structConn || null;
        }

        if (!models || models.every(m => m.length === 0)) {
            throw new Error(`Could not parse any models or atoms from ${name}.`);
        }

        // CHAIN SELECTION, applied before anything downstream sees the atoms -
        // ahead of the biounit expansion in particular, so asking for one chain
        // of an assembly does not first build every copy of every chain and
        // then throw most of it away.
        if (chainFilter && chainFilter.length) {
            const exact = new Set(chainFilter);
            const loose = new Set(chainFilter.map((c) => c.toUpperCase()));
            const keep = (a) => {
                const ch = a && a.chain;
                if (ch === undefined || ch === null) return false;
                return exact.has(ch) || loose.has(String(ch).toUpperCase());
            };
            const filtered = models.map((m) => m.filter(keep));
            if (filtered.every((m) => m.length === 0)) {
                const present = [...new Set(models.flat()
                    .map((a) => a && a.chain).filter((c) => c !== undefined && c !== null))];
                throw new Error(`No chain ${chainFilter.join(', ')} in this entry. `
                    + `Chains present: ${present.join(', ') || 'none'}.`);
            }
            models = filtered;
        }

        // Apply biounit transformation to all models if requested
        if (wantBU && models.length > 0) {

            // Fast-negative: only scan for BU if the file hints it's present
            const hasBiounitHints = isBCIF
                ? !!(cachedLoops && cachedLoops.length > 0)
                : (isCIF
                    ? /_pdbx_struct_(assembly_gen|oper_list)\./.test(text)
                    : /REMARK 350/.test(text));

            // Extract operations ONCE for all models using unified function
            // Pass cached loops to avoid re-parsing
            const operations = hasBiounitHints
                ? extractBiounitOperations(isBCIF ? '' : text, isCIF, cachedLoops)
                : null;
            if (hasBiounitHints) {
            }

            if (operations && operations.length > 0) {
                // Apply operations to each model using unified function
                models = models.map(modelAtoms =>
                    applyBiounitOperationsToAtoms(modelAtoms, operations)
                );
            }
            // If no operations found, models stay as-is (no transformation needed)
        }
    } catch (e) {
        console.error("Parsing failed:", e);
        setStatus(`Error: ${e.message}`, true);
        return 0;
    }

    let framesAdded = 0;
    const loadAsFramesCheckbox = document.getElementById('loadAsFramesCheckbox');
    const alignFramesCheckbox = document.getElementById('alignFramesCheckbox');
    const shouldAlign = alignFramesCheckbox ? alignFramesCheckbox.checked : false;

    // Check if object with same name already exists in tempBatch or pendingObjects
    // If it exists in tempBatch (current upload batch), reuse it to accumulate frames
    // If it exists in pendingObjects (from previous upload), replace it
    const existingTempIndex = tempBatch.findIndex(obj => obj.name === targetObjectName);
    let targetObject;

    if (existingTempIndex >= 0) {
        // Reuse existing object from current batch to accumulate frames
        targetObject = tempBatch[existingTempIndex];
    } else {
        // Check if object exists in pendingObjects (from previous upload) and remove it
        const existingGlobalIndex = pendingObjects.findIndex(obj => obj.name === targetObjectName);
        if (existingGlobalIndex >= 0) {
            pendingObjects.splice(existingGlobalIndex, 1);
        }

        // Create new object and add to tempBatch
        targetObject = { name: targetObjectName, frames: [] };
        tempBatch.push(targetObject);
    }

    const isTrajectory = (loadAsFramesCheckbox.checked ||
        targetObject.frames.length > 0 ||
        models.length > 1);

    // WHAT THE CRYSTAL BROUGHT, DROPPED BEFORE ANYTHING SEES IT. A buffer salt
    // or a cryoprotectant is a real residue in the file and not a part of the
    // molecule; drawn beside the one ligand that matters it has the same
    // weight. Filtered at the ATOM list, like the ligand switch below it, so
    // nothing downstream - positions, bonds, the sequence panel, picking -
    // ever learns they were there. Switch it off and they all come back.
    // See CRYSTAL_ADDITIVES in src/io/parse.js for what is on the list and, more
    // importantly, what is deliberately not.
    function maybeFilterAdditives(atoms) {
        if (window.viewerConfig?.ui?.filterAdditives === false) return atoms;
        const drop = window.CRYSTAL_ADDITIVES;
        if (!drop || !drop.size) return atoms;
        // ...AND THE IONS THERE ARE HUNDREDS OF. A single magnesium is an
        // active site; 4UG0's 239 are the mortar a ribosome is built with.
        // Counted per RESIDUE, and only for single-atom ones - see
        // CROWD_ION_COUNT in src/io/parse.js.
        const crowd = window.CROWD_ION_COUNT || 20;
        const per = new Map();          // code -> { res, mono }
        let runKey = null; let runCode = null; let runLen = 0;
        const flush = () => {
            if (runCode === null) return;
            let e = per.get(runCode);
            if (!e) { e = { res: 0, mono: true }; per.set(runCode, e); }
            e.res++;
            if (runLen > 1) e.mono = false;
        };
        for (const a of atoms) {
            if (!a || a.record !== 'HETATM') continue;
            const key = a.chain + ':' + a.resSeq + ':' + a.resName;
            if (key !== runKey) { flush(); runKey = key; runCode = a.resName; runLen = 0; }
            runLen++;
        }
        flush();
        const crowded = new Set();
        for (const [code, e] of per) {
            if (e.mono && e.res > crowd) crowded.add(code);
        }
        let n = 0;
        const kept = atoms.filter((a) => {
            if (!a || a.record !== 'HETATM') return true;
            if (!drop.has(a.resName) && !crowded.has(a.resName)) return true;
            n++;
            return false;
        });
        return n ? kept : atoms;
    }

    function maybeFilterLigands(atoms) {
        const shouldLoadLigands = window.viewerConfig?.ui?.loadLigands ?? false;
        if (shouldLoadLigands) return atoms;

        // Use modresMap and chemCompMap from parent scope (from parse results)
        // Group positions by residue to check for structural characteristics
        const residueMap = new Map();
        // Grouped by RUN, not by rebuilding the key for every atom - see
        // convertParsedToFrameData in src/io/parse.js, which groups the same way and
        // explains why.
        let runChain = null, runSeq = null, runName = null, residue = null;
        for (const atom of atoms) {
            if (!atom) continue;
            if (residue === null || atom.chain !== runChain
                || atom.resSeq !== runSeq || atom.resName !== runName) {
                const resKey = `${atom.chain}:${atom.resSeq}:${atom.resName}`;
                residue = residueMap.get(resKey);
                if (!residue) {
                    residue = {
                        resName: atom.resName,
                        record: atom.record,
                        chain: atom.chain,
                        resSeq: atom.resSeq,
                        atoms: []
                    };
                    residueMap.set(resKey, residue);
                }
                runChain = atom.chain; runSeq = atom.resSeq; runName = atom.resName;
            }
            residue.atoms.push(atom);
        }

        // Convert residueMap to array for connectivity checks
        const allResidues = Array.from(residueMap.values());

        // Grouped by chain in file order - see inFileChainOrder
        inFileChainOrder(allResidues);

        // Use the same classification logic as convertParsedToFrameData
        // to ensure consistency (with connectivity checks)
        const result = atoms.filter(a => {
            if (!a) return false;
            // ATOM records are always kept (standard protein/nucleic)
            if (a.record !== 'HETATM') return true;

            // For HETATM: check if it's a real amino acid or nucleic acid
            const resKey = `${a.chain}:${a.resSeq}:${a.resName}`;
            const residue = residueMap.get(resKey);
            if (!residue) return false;

            // Use the unified classification functions from src/io/parse.js with connectivity checks
            const is_protein = isRealAminoAcid(residue, modresMap, chemCompMap, allResidues);
            const nucleicType = isRealNucleicAcid(residue, modresMap, chemCompMap, allResidues);

            // Keep if it's a real protein or nucleic acid, filter out if it's a ligand
            return is_protein || (nucleicType !== null);
        });


        return result;
    }

    // ========================================================================
    // STEP 1: Load all frames into memory
    // ========================================================================
    const rawFrames = [];
    let previousBonds = undefined; // Track bonds for change detection
    // 🔴 THE MODELS OF ONE FILE ARE ALWAYS FRAMES OF ONE OBJECT.
    //
    // "Load as Frames" answers a question about FILES - do several structures
    // become one object with frames, or one object each - and it used to
    // answer a second question with the same tick: whether the MODELS inside a
    // single file were split into `NAME_model_2`, `NAME_model_3` and so on.
    // That was survivable while the box was ticked by default. It is not now
    // that it is not: dropping ONE 20-model NMR ensemble would come back as
    // twenty objects, which is nothing the reader asked for and has nothing to
    // do with how many files they dropped.
    //
    // `isTrajectory` above already reads `models.length > 1` on its own, so
    // the two halves of the old behaviour disagreed with each other anyway.
    for (let i = 0; i < models.length; i++) {

        // ONLY THE PAE NEEDS THIS, so only build it when there is a PAE.
        //
        // Everything down to the end of this block exists to produce
        // originalIsLigandPosition, and that is read in exactly one place -
        // the `if (paeData)` branch below - to line a PAE matrix up with the
        // positions it was computed for. Building it unconditionally means a
        // SECOND full convertParsedToFrameData over every atom, plus a residue
        // map and a per-position classification, for every structure whether
        // it has a PAE or not.
        //
        // On 3J3Q that is 2.7 s of a 13 s load: convertParsedToFrameData
        // measured 5.5 s across both call sites against 2.8 s for the one that
        // feeds the drawing.
        let originalFrameData = null;
        const originalIsLigandPosition = [];
        if (paeData) {
            // Convert original model to identify which positions are ligands
            // This is needed to filter PAE matrix correctly
            // We need to identify ligands in the ORIGINAL model to map PAE positions correctly
            // IMPORTANT: includeAllResidues=true ensures ALL positions are included to match PAE matrix size
            originalFrameData = convertParsedToFrameData(models[i], modresMap, chemCompMap, true, conectMap, structConn, chemCompBondMap);

            // Build position map from original model for classification
            const originalResidueMap = new Map();
            for (const atom of models[i]) {
                if (!atom || atom.resName === 'HOH') continue;
                const resKey = `${atom.chain}:${atom.resSeq}:${atom.resName}`;
                if (!originalResidueMap.has(resKey)) {
                    originalResidueMap.set(resKey, {
                        resName: atom.resName,
                        record: atom.record,
                        chain: atom.chain,
                        resSeq: atom.resSeq,
                        atoms: []
                    });
                }
                originalResidueMap.get(resKey).atoms.push(atom);
            }

            // Convert to array for connectivity checks
            const originalAllResidues = Array.from(originalResidueMap.values());
            inFileChainOrder(originalAllResidues);

            // Map each position in originalFrameData to its corresponding position and check if it's a ligand
            

            // Cache classification results per position to avoid re-classifying the same position
            const residueClassificationCache = new Map(); // resKey -> {is_protein, nucleicType}

            if (originalFrameData.position_types && originalFrameData.position_names && originalFrameData.residue_numbers) {
                for (let idx = 0; idx < originalFrameData.position_types.length; idx++) {
                    const positionType = originalFrameData.position_types[idx];
                    const resName = originalFrameData.position_names[idx];
                    const resSeq = originalFrameData.residue_numbers[idx];
                    const chain = originalFrameData.chains ? originalFrameData.chains[idx] : '';

                    // Find the position in the original model
                    const resKey = chain + ':' + resSeq + ':' + resName;
                    const residue = originalResidueMap.get(resKey);

                    if (residue) {
                        // Check cache first to avoid re-classifying the same position
                        let classification = residueClassificationCache.get(resKey);
                        if (!classification) {
                            // Use the same classification logic as maybeFilterLigands (with connectivity checks)
                            const is_protein = isRealAminoAcid(residue, modresMap, chemCompMap, originalAllResidues);
                            const nucleicType = isRealNucleicAcid(residue, modresMap, chemCompMap, originalAllResidues);

                            // Cache the result
                            classification = { is_protein, nucleicType };
                            residueClassificationCache.set(resKey, classification);
                        }

                        // It's a ligand if it's NOT protein AND NOT nucleic acid
                        originalIsLigandPosition.push(!classification.is_protein && classification.nucleicType === null);
                    } else {
                        // If we can't find the residue, use the position type as fallback
                        originalIsLigandPosition.push(positionType === 'L');
                    }
                }
            } else {
                // Fallback: use position_types if available
                originalIsLigandPosition.push(...(originalFrameData.position_types ?
                    originalFrameData.position_types.map(type => type === 'L') :
                    Array(originalFrameData.coords.length).fill(false)));
            }
        }

        // Filter ligands from model
        setStage('Grouping residues');
        // ...but only where there is something to wait for: a trajectory runs
        // this loop once per model, and a model can be 0.1 ms of work against a
        // 4 ms clamped timer. See yieldIfBusy in src/io/parse.js.
        await yieldIfBusy();
        const model = maybeFilterLigands(maybeFilterAdditives(models[i]));

        // Convert parsed atoms to frame data
        // Pass conectMap (PDB) and structConn (CIF) for bond resolution
        setStage('Building positions');
        await yieldIfBusy();
        let frameData = await convertParsedToFrameDataAsync(
            model,
            modresMap,
            chemCompMap,
            false, // includeAllResidues = false (normal mode)
            conectMap,
            structConn,
            chemCompBondMap
        );
        setStage('Preparing frames');
        if (frameData.coords.length === 0) continue;

        // Store PAE data
        if (paeData) {
            // Check if ligands should be filtered (loadLigands=false means ignoreLigands=true)
            const loadLigands = window.viewerConfig && window.viewerConfig.ui?.loadLigands !== undefined
                ? window.viewerConfig.ui.loadLigands
                : true; // Default to loading ligands
            const ignoreLigands = !loadLigands;

            if (ignoreLigands && originalIsLigandPosition.length > 0) {
                // PAE matrix indices map directly to position indices in originalFrameData
                // We need to filter out ligand positions from the PAE matrix

                // Count total ligands identified

                // Determine dimensions
                const isFlat = !!paeData.buffer;
                const n = isFlat ? Math.sqrt(paeData.length) : paeData.length;
                const m = originalIsLigandPosition.length;

                // First, check if PAE size matches originalFrameData size
                if (n === m) {
                    // Sizes match - PAE includes all positions, filter out ligands
                    frameData.pae = filterPAEForLigands(paeData, originalIsLigandPosition);
                } else if (n < m) {
                    // PAE is smaller - it might already exclude ligands, but we need to verify
                    // Count how many ligands are in the first n positions
                    let ligandCountInPAERange = 0;
                    for (let i = 0; i < n; i++) {
                        if (originalIsLigandPosition[i]) {
                            ligandCountInPAERange++;
                        }
                    }

                    if (ligandCountInPAERange > 0) {
                        // PAE includes some ligands in its range, filter them out
                        // Create a truncated ligand position array for the PAE range
                        const truncatedLigandPositions = originalIsLigandPosition.slice(0, n);
                        frameData.pae = filterPAEForLigands(paeData, truncatedLigandPositions);
                    } else {
                        // No ligands in PAE range - PAE already excludes ligands, use as-is
                        frameData.pae = isFlat ? paeData.slice() : paeData.map(row => [...row]);
                    }
                } else {
                    // PAE is larger - truncate to match originalFrameData size, then filter
                    console.warn(`PAE matrix size (${n}) is larger than frame data size (${m}). Truncating and filtering...`);

                    if (isFlat) {
                        // Truncate flat array to m x m
                        const truncated = new paeData.constructor(m * m);
                        for (let i = 0; i < m; i++) {
                            for (let j = 0; j < m; j++) {
                                truncated[i * m + j] = paeData[i * n + j];
                            }
                        }
                        frameData.pae = filterPAEForLigands(truncated, originalIsLigandPosition);
                    } else {
                        const truncatedPae = paeData.slice(0, m).map(row =>
                            row.slice(0, m)
                        );
                        frameData.pae = filterPAEForLigands(truncatedPae, originalIsLigandPosition);
                    }
                }
            } else {
                frameData.pae = (paeData && paeData.buffer) ? paeData.slice() : paeData.map(row => [...row]);
            }
        } else {
            frameData.pae = null;
        }

        // Extract ligand bonds from the model (per-frame with change detection)
        // Only include bonds in frameObj if they differ from previous frame
        let bonds = undefined;

        // Check if explicit bonds were already parsed and returned in frameData
        if (frameData.bonds && frameData.bonds.length > 0) {
            // This frame has explicit bonds defined
            bonds = frameData.bonds;
        } else if (i === 0) {
            // Only compute fallback bonds for frame 0 (will be inherited by other frames)
            const hasLigands = frameData.position_types && frameData.position_types.some(type => type === 'L');

            if (hasLigands) {
                // Fallback: Extract bonds using distance-based method
                const extractedBonds = extractLigandBondsFromAtoms(model, frameData);
                if (extractedBonds && extractedBonds.length > 0) {
                    bonds = extractedBonds;
                }
            }
            // If no ligands, silently skip bond extraction
        }
        // For frames > 0 without explicit bonds: undefined = inherit from frame 0 in viewer

        // Deep copy frame data
        const frameObj = {
            coords: frameData.coords.map(c => [...c]),
            chains: frameData.chains ? [...frameData.chains] : undefined,
            position_types: frameData.position_types ? [...frameData.position_types] : undefined,
            plddts: frameData.plddts ? [...frameData.plddts] : undefined,
            position_names: frameData.position_names ? [...frameData.position_names] : undefined,
            // 🔴 THE FILE'S OWN DISULFIDES, BY RESIDUE, and named here because
            // this copy is field by field: a field nobody writes down is
            // silently dropped, which is the trap this file keeps falling into
            // (see _remapObjectState's note, and extractedFrame). Without this
            // line the renderer never learns the file declared any, falls back
            // to its 2.5 A distance rule, and the count flickers frame to
            // frame on anything that moves.
            disulfideResidues: frameData.disulfideResidues
                ? frameData.disulfideResidues.map((q) => [...q]) : undefined,
            // ...and the file's other covalent links - [resA, resB, atomA,
            // atomB] - named here for exactly the reason above it: this copy is
            // field by field, so a field nobody writes down is dropped without
            // a word, and the renderer would never learn the haem is bonded to
            // anything.
            covalentLinks: frameData.covalentLinks
                ? frameData.covalentLinks.map((q) => [...q]) : undefined,
            // A LIGAND ATOM'S OWN NAME AND ELEMENT, present only where the file
            // had a ligand in it. The element is what colour-by-element reads;
            // the name is what the atom is called.
            position_elements: frameData.position_elements ? [...frameData.position_elements] : undefined,
            residue_numbers: frameData.residue_numbers ? [...frameData.residue_numbers] : undefined,
            pae: frameData.pae,
            // Carried by REFERENCE, not copied. This is a read-only table of
            // typed arrays, rebuilt from scratch on every parse and never
            // mutated, so copying it would double the memory to no end. It has
            // to be listed here at all because this object is assembled field by
            // field - anything not named is silently dropped, which is how side
            // chains came to be captured, stored and then lost before the
            // renderer ever saw them.
            //
            // Coefficients are relative to the residue's own backbone frame, so
            // the re-centring that happens to coords below does not touch them.
            sidechains: frameData.sidechains,
            // WHERE THIS FRAME CAME FROM. Loading a folder of predictions as
            // frames used to lose which file each one was: the object took one
            // name and the frames were numbered. The strip shows this beside
            // the frame counter, so a frame you are looking at can be named.
            // A multi-model file adds the model's own number, since the file
            // name alone would say the same thing for every frame in it.
            name: models.length > 1 ? `${name} #${i + 1}` : name
        };

        // Only include bond data if it differs from previous frame (optimization)
        // Compare current bonds with previous frame's bonds
        const bondsChanged = (i === 0) || // Always include for first frame
            (bonds !== undefined && bonds !== previousBonds);

        if (bondsChanged && bonds !== undefined) {
            frameObj.bonds = bonds;
        }
        // If bonds haven't changed, omit from frameObj - viewer will inherit

        // Track bonds for next iteration
        if (bonds !== undefined) {
            previousBonds = bonds;
        }

        rawFrames.push(frameObj);
    }


    if (rawFrames.length === 0) {
        setStatus(`Warning: Found models, but no backbone atoms in ${name}.`, true);
        return 0;
    }

    // ========================================================================
    // STEP 2: Align each new frame to the first frame (if alignment is enabled)
    // ========================================================================
    // When loading as frames, targetObject.frames already contains previous frames
    // We need to align new frames (rawFrames) to the first frame in targetObject.frames
    if (isTrajectory && shouldAlign) {
        // Determine reference frame: first frame in targetObject (if exists) or first in rawFrames
        const referenceFrames = targetObject.frames.length > 0 ? targetObject.frames : rawFrames;
        const firstFrame = referenceFrames[0];

        if (firstFrame && rawFrames.length > 0) {
            // WHICH CHAIN TO ALIGN ON. The Align chain field, when it names one
            // the structure has; otherwise the first chain in the reference
            // frame, which is what this always did.
            //
            // A name that is not there is SAID, not silently ignored: asking to
            // align on B and getting A without being told is the kind of thing
            // that is only noticed much later, in a figure.
            let alignmentChainId = null;
            const wanted = (document.getElementById('alignChainInput')?.value || '').trim();
            if (wanted && firstFrame.chains) {
                if (firstFrame.chains.includes(wanted)) {
                    alignmentChainId = wanted;
                } else {
                    // ...case-insensitively too, since chain ids are usually
                    // typed in whatever case is to hand
                    const hit = firstFrame.chains.find((c) => c
                        && c.toUpperCase() === wanted.toUpperCase());
                    if (hit) alignmentChainId = hit;
                }
                if (alignmentChainId === null) {
                    setStatus(`No chain "${wanted}" in ${targetObjectName} - aligning on `
                        + `the first chain instead.`, true);
                }
            }
            if (alignmentChainId === null
                && firstFrame.chains && firstFrame.chains.length > 0) {
                // Find first non-empty chain ID
                for (let j = 0; j < firstFrame.chains.length; j++) {
                    const chainId = firstFrame.chains[j];
                    if (chainId && chainId.trim() !== '') {
                        alignmentChainId = chainId;
                        break;
                    }
                }
            }

            // Extract alignment coordinates from reference frame (first frame)
            const firstFrameAlignCoords = [];
            if (alignmentChainId !== null) {
                for (let j = 0; j < firstFrame.coords.length; j++) {
                    if (firstFrame.chains && firstFrame.chains[j] === alignmentChainId) {
                        firstFrameAlignCoords.push([...firstFrame.coords[j]]); // Copy array
                    }
                }
            } else {
                // No chain information - use all positions from reference frame
                for (let j = 0; j < firstFrame.coords.length; j++) {
                    firstFrameAlignCoords.push([...firstFrame.coords[j]]); // Copy array
                }
            }

            // Align each new frame in rawFrames to the reference frame
            for (let i = 0; i < rawFrames.length; i++) {
                const currFrame = rawFrames[i];

                // Extract alignment coordinates from current frame
                const currFrameAlignCoords = [];
                if (alignmentChainId !== null) {
                    for (let j = 0; j < currFrame.coords.length; j++) {
                        if (currFrame.chains && currFrame.chains[j] === alignmentChainId) {
                            currFrameAlignCoords.push([...currFrame.coords[j]]); // Copy array
                        }
                    }
                } else {
                    // No chain information - use all positions
                    for (let j = 0; j < currFrame.coords.length; j++) {
                        currFrameAlignCoords.push([...currFrame.coords[j]]); // Copy array
                    }
                }

                // Only align if we have matching coordinate counts
                if (firstFrameAlignCoords.length > 0 &&
                    currFrameAlignCoords.length > 0 &&
                    firstFrameAlignCoords.length === currFrameAlignCoords.length) {
                    try {
                        // Align current frame to reference frame
                        const alignedCoords = align_a_to_b(
                            currFrame.coords,           // All coordinates of current frame
                            currFrameAlignCoords,       // Alignment subset of current frame
                            firstFrameAlignCoords       // Alignment subset of reference frame
                        );

                        // Update all coordinates in the frame
                        for (let k = 0; k < currFrame.coords.length; k++) {
                            currFrame.coords[k][0] = alignedCoords[k][0];
                            currFrame.coords[k][1] = alignedCoords[k][1];
                            currFrame.coords[k][2] = alignedCoords[k][2];
                        }
                    } catch (e) {
                        console.error(`Alignment failed for frame ${targetObject.frames.length + i + 1} of ${targetObjectName}:`, e);
                        setStatus(
                            `Warning: Alignment failed for frame ${targetObject.frames.length + i + 1} in ${targetObjectName}. See console.`,
                            true
                        );
                    }
                } else if (firstFrameAlignCoords.length !== currFrameAlignCoords.length) {
                    // Chain length mismatch - log warning
                    console.warn(
                        `Alignment skipped for frame ${targetObject.frames.length + i + 1} of ${targetObjectName}: ` +
                        `chain length mismatch (reference: ${firstFrameAlignCoords.length}, frame: ${currFrameAlignCoords.length})`
                    );
                }
            }
        }
    }

    // ========================================================================
    // STEP 3: NOTHING. FRAMES KEEP THE COORDINATES THEIR FILE GAVE THEM.
    // ========================================================================
    // There was a centring here, and it moved every frame so that its first
    // chain's centroid sat on the reference frame's - the object's own first
    // frame, or the first of the batch. It was for DRIFT: frame 30 of a
    // trajectory that has wandered off, put back beside frame 0.
    //
    // 🔴 IT ONLY EVER RAN WITH ALIGN FRAMES OFF, WHICH IS THE ONE STATE THAT
    // ASKS FOR NOTHING TO MOVE. With the switch on, STEP 2 has already placed
    // every frame by Kabsch - the rotation AND the translation - so the block
    // took a zero offset and did nothing; with it off, it translated each
    // frame onto the first one's centre. Reported exactly that way: "when I
    // disable this, frames are still being aligned, or at least being centred
    // to match the first frame". A switch whose OFF position still moves the
    // structure halfway is worse than no switch.
    //
    // So the drift removal is gone rather than gated: gated on the switch it
    // is unreachable code, since the only state it fires in is the one the
    // switch turns off. Align Frames is the whole of "put these frames on top
    // of each other"; off means the file's own coordinates, which is also what
    // makes an unaligned trajectory show the drift it actually has.
    // The camera still frames each object on its own centre
    // (_recomputeObjectStats), so a structure far from the origin is drawn
    // where it always was.

    // ========================================================================
    // STEP 4: Add processed frames to targetObject
    // ========================================================================
    for (const rawFrame of rawFrames) {
        targetObject.frames.push(rawFrame);
        framesAdded++;
    }

    if (framesAdded === 0) {
        setStatus(`Warning: Found models, but no backbone atoms in ${name}.`, true);
    }

    return framesAdded;
}

function applyPendingObjects() {
    const viewerContainer = document.getElementById('viewer-container');
    const topPanelContainer = document.getElementById('sequence-viewer-container');
    const objectSelect = document.getElementById('objectSelect');
    const r = viewerApi?.renderer;

    if (!viewerApi || pendingObjects.length === 0) {
        if (viewerContainer) viewerContainer.style.display = 'none';
        setStatus(readyStatus());
        return;
    }

    const snapshot = r ? {
        object: r.currentObjectName,
        frame: (typeof r.currentFrame === 'number') ? r.currentFrame : null
    } : null;

    const existing = new Set(Object.keys(r?.objectsData || {}));
    const newNames = [];

    if (r) r._batchLoading = true;

    for (const obj of pendingObjects) {
        if (!obj || !obj.frames || obj.frames.length === 0) continue;

        // ...AND ONLY THE ONES THIS LOAD BROUGHT. `pendingObjects` accumulates
        // across loads and is only emptied by Clear All, so this loop rebuilt
        // EVERY object already in the viewer on every load - dropping what each
        // one remembered: its hidden backbone, its side chains, its bases, its
        // forced SSE, its colours, its contacts. Colour a residue, load a
        // second file, and the colour was gone.
        //
        // An object already put into the renderer is left alone. A re-FETCH
        // replaces its pending entry with a fresh one (see the splice where a
        // batch is queued), so it is unmarked and IS rebuilt - which is what
        // "always replace to avoid mixing data" was for.
        if (obj._appliedToRenderer && existing.has(obj.name)) {
            newNames.push(obj.name);
            continue;
        }

        // Always replace objects with the same name to avoid mixing data
        if (existing.has(obj.name)) {
            if (r.objectSelect) {
                const option = r.objectSelect.querySelector(`option[value="${obj.name}"]`);
                if (option) option.remove();
            }
            if (objectSelect) {
                const option = objectSelect.querySelector(`option[value="${obj.name}"]`);
                if (option) option.remove();
            }
            if (r.objectsData[obj.name]) {
                delete r.objectsData[obj.name];
            }
            existing.delete(obj.name);
        }

        // Create and feed frames (new or replaced)
        r.addObject(obj.name);
        obj._appliedToRenderer = true;
        newNames.push(obj.name);
        for (const frame of obj.frames) {
            r.addFrame(frame, obj.name);
        }

        // Set MSA data (replacing any existing MSA)
        if (r && obj.msa && r.objectsData[obj.name]) {
            r.objectsData[obj.name].msa = obj.msa;
        }

        // Set contacts data (replacing any existing contacts)
        if (r && obj.contacts && r.objectsData[obj.name]) {
            r.objectsData[obj.name].contacts = obj.contacts;
            // Invalidate segment cache so contacts are regenerated
            r.cachedSegmentIndices = null;
            // Trigger re-render to show contacts
            if (r.currentObjectName === obj.name) {
                const currentFrame = r.currentFrame;
                r.setFrame(currentFrame);
            }
        }
    }

    if (pendingObjects.length > 0) {
        // Ensure canvas dimensions are set before showing container to prevent ResizeObserver render
        const canvasContainer = viewerContainer?.querySelector('#canvasContainer');
        const canvas = viewerContainer?.querySelector('#canvas');
        if (canvasContainer && canvas && r) {
            // Set explicit dimensions to prevent ResizeObserver from detecting a size change
            const computed = window.getComputedStyle(canvasContainer);
            const width = parseInt(computed.width) || 600;
            const height = parseInt(computed.height) || 600;
            if (width > 0 && height > 0) {
                canvas.style.width = width + 'px';
                canvas.style.height = height + 'px';
                // SAME DPR POLICY as core/mol.js's canvas setup, and the two
                // must stay in step or the app sizes for one resolution and the
                // renderer draws at another.
                //
                // THE 1.5x CAP IS GONE. It bought performance by drawing fewer
                // pixels than the display has - on a 2x screen a 598px canvas
                // got an 897px backing store and the result was resampled up,
                // which is exactly the softness it looks like. That trade was
                // worth making when every frame was a full canvas repaint; it
                // is the wrong way round now that the GPU path draws a frame in
                // a couple of milliseconds and paint is not the bottleneck.
                // window.canvasDPR still overrides, so window.canvasDPR = 1.5
                // puts the old behaviour back without a rebuild.
                const dpr = window.canvasDPR !== undefined
                    ? window.canvasDPR : (window.devicePixelRatio || 1);
                canvas.width = width * dpr;
                canvas.height = height * dpr;
                const ctx = canvas.getContext('2d');
                ctx.scale(dpr, dpr);
                r._updateCanvasDimensions?.();
            }
        }
        if (viewerContainer) viewerContainer.style.display = 'flex';
        if (topPanelContainer) topPanelContainer.style.display = 'block';
    }

    if (r) r._batchLoading = false;

    if (newNames.length > 0) {
        // THE FILE JUST DROPPED, which on this path is the last of them - a
        // drop is a request to look at what was dropped, whatever is already
        // on the page. Choosing by frame count was tried here too and declined
        // with the notebook's; see parts/ui.js for the reasoning and what the
        // attempt turned up.
        const show = newNames[newNames.length - 1];
        if (r?._switchToObject) r._switchToObject(show);
        tubeByDefaultIfBig(r, show);
        dropToTubeIfCartoonWontFit(r);
        // a new object is a new depth range, and loading one does not go
        // through the object dropdown's change event
        setTimeout(syncClipPanelToObject, 0);
        if (r?.objectSelect) r.objectSelect.value = show;
        if (objectSelect) objectSelect.value = show;
        if (r?.updateHeatmapPanelVisibility) r.updateHeatmapPanelVisibility();
        if (r?.updateScatterContainerVisibility) r.updateScatterContainerVisibility();
        if (typeof updateObjectNavigationButtons === 'function') updateObjectNavigationButtons();
        if (window.SEQ?.clearPreview) window.SEQ.clearPreview();
        // Re-run the Ortho slider now the object is in and switched to. Focal
        // length is scaled by the object's size, which is only known once it is
        // loaded, and the switch above restores that object's own viewerState -
        // so this has to come last or it gets overwritten.
        if (r?.orthoSlider) r.orthoSlider.dispatchEvent(new Event('input'));
        if (typeof window !== 'undefined' && window.SEQ && (window.SEQ.buildViewDeferred || window.SEQ.buildView)) {
            (window.SEQ.buildViewDeferred || window.SEQ.buildView)();
        }
        if (window.updateMSAChainSelectorIndex) window.updateMSAChainSelectorIndex();
        if (window.updateMSAContainerVisibility) window.updateMSAContainerVisibility();
        if (r?.updateUIControls) r.updateUIControls();
        updateFrameNameLabel();

        // Load frame and apply best view rotation WITHOUT intermediate renders
        if (r?.setFrame) {
            r.setFrame(0, true); // Load frame, skip intermediate render
        }
        if (typeof applyBestViewRotation === 'function') applyBestViewRotation(false); // Will render once
    } else if (snapshot?.object && r?.objectsData?.[snapshot.object]) {
        // No new objects: restore the previous object/frame
        if (r?._switchToObject) r._switchToObject(snapshot.object);
        if (typeof snapshot.frame === 'number' && r?.setFrame) r.setFrame(snapshot.frame);
        if (r?.render) r.render();
        if (r?.objectSelect) r.objectSelect.value = snapshot.object;
        if (objectSelect) objectSelect.value = snapshot.object;
        if (r?.updateHeatmapPanelVisibility) r.updateHeatmapPanelVisibility();
        if (typeof updateObjectNavigationButtons === 'function') updateObjectNavigationButtons();
        if (window.SEQ?.clearPreview) window.SEQ.clearPreview();
        if (typeof window !== 'undefined' && window.SEQ && (window.SEQ.buildViewDeferred || window.SEQ.buildView)) {
            (window.SEQ.buildViewDeferred || window.SEQ.buildView)();
        }
        if (window.updateMSAChainSelectorIndex) window.updateMSAChainSelectorIndex();
        if (window.updateMSAContainerVisibility) window.updateMSAContainerVisibility();
    } else {
        setStatus("Error: No valid structures were loaded to display.", true);
        if (viewerContainer) viewerContainer.style.display = 'none';
    }
}
