// ============================================================================
// src/app/upload.js
// -----------------
// AI Context: STANDALONE WEB APP FILE UPLOAD, DROP & VIRTUAL INGESTION
// Split out of src/app/main.js; shares global classic-script scope.
// ============================================================================

/**
 * Load structures, PAE matrices, alignments and contacts into the app.
 *
 * THE INGESTION PATH, EXPOSED. processFiles already takes VIRTUAL files -
 * `{ name, readAsync }` - rather than File objects, because a ZIP entry is not
 * a File either. That makes it the natural entry for anything that produces a
 * structure in memory: a page embedding this app can hand over a prediction it
 * just computed without writing it to disk, wrapping it in a File, and
 * replaying a change event on a hidden input to get back here.
 *
 * Extensions decide what a file IS - .pdb/.cif/.ent structure, .json a PAE
 * matrix paired to one by basename, .a3m/.fasta/.sto an alignment, .cst
 * contacts - so the caller names its files rather than declaring their kinds.
 *
 * @param {{name: string, readAsync: (type?: string) => Promise<string>}[]} files
 * @param {boolean} loadAsFrames  several structures as frames of one object
 * @param {string|null} [groupName]
 * @returns {Promise<{objectsLoaded: number, framesAdded: number,
 *   structureCount: number, paePairedCount: number, isTrajectory: boolean}>}
 */
window.py2dmolLoadFiles = (files, loadAsFrames = true, groupName = null) =>
    processFiles(files, loadAsFrames, groupName);

async function processFiles(files, loadAsFrames, groupName = null) {
    beginProgress();
    const tempBatch = [];
    let overallTotalFramesAdded = 0;
    let paePairedCount = 0;

    const structureFiles = [];
    const jsonFiles = [];
    const stateFiles = [];
    const msaFiles = [];
    const contactFiles = [];

    // First pass: identify state files and MSA files
    for (const file of files) {
        const nameLower = file.name.toLowerCase();
        if (file.name.startsWith('__MACOSX/') || file.name.startsWith('._')) continue;

        // Check for state file extension
        if (nameLower.endsWith('.py2dmol.json')) {
            stateFiles.push(file);
        } else if (nameLower.endsWith('.json')) {
            jsonFiles.push(file);
        } else if (nameLower.match(/\.(cif|pdb|ent)$/)) {
            structureFiles.push(file);
        } else if (nameLower.endsWith('.a3m') ||
            nameLower.endsWith('.fasta') ||
            nameLower.endsWith('.fa') ||
            nameLower.endsWith('.fas') ||
            nameLower.endsWith('.sto')) {
            msaFiles.push(file);
        } else if (nameLower.endsWith('.cst')) {
            contactFiles.push(file);
        }
    }

    // Helper functions are now in global scope (defined above)
    // Check if PAE and MSA loading are enabled
    const loadPAECheckbox = document.getElementById('loadPAECheckbox');
    const loadMSACheckbox = document.getElementById('loadMSACheckbox');
    const loadPAE = loadPAECheckbox ? loadPAECheckbox.checked : true; // Default to enabled
    const loadMSA = loadMSACheckbox ? loadMSACheckbox.checked : false; // Default to disabled

    // Store MSA files for processing after structures are loaded
    // If there are no structure files, always process MSA files (MSA-only mode)
    // Otherwise, only process MSA files if the checkbox is checked
    const msaFilesToProcess = msaFiles.length > 0 && (structureFiles.length === 0 || loadMSA) ? msaFiles : [];


    // Pre-extract all JSON files in parallel to avoid sequential decompression bottleneck
    let jsonFileDataArray = [];
    if (jsonFiles.length > 0) {
        const jsonFileDataPromises = jsonFiles.map(async (jsonFile) => {
            try {
                const jsonText = await jsonFile.readAsync("text");
                return { file: jsonFile, text: jsonText, error: null };
            } catch (e) {
                console.warn(`Failed to read JSON file ${jsonFile.name}:`, e);
                return { file: jsonFile, text: null, error: e };
            }
        });

        jsonFileDataArray = await Promise.all(jsonFileDataPromises);
    }

    // Now process all the extracted files in parallel
    const jsonContentsMap = new Map();
    const jsonLoadPromises = jsonFileDataArray.map(async ({ file: jsonFile, text: jsonText, error }) => {
        if (error || !jsonText) {
            return;
        }

        try {
            // Try fast PAE extraction first (avoids parsing entire JSON)
            const fastPae = fastExtractPaeFromText(jsonText);

            if (fastPae) {
                // Successfully extracted PAE directly, store it
                const jsonBaseName = jsonFile.name.replace(/\.json$/i, '');
                // Store as a minimal object with just the PAE data
                // Note: fastPae is now a Uint8Array
                jsonContentsMap.set(jsonBaseName, { data: fastPae, is_pae_extracted: true });
            } else {
                // Fall back to full JSON parse (for state files or non-PAE JSONs)
                const jsonObject = JSON.parse(jsonText);

                // Check if this is a state file (has objects array)
                if (jsonObject.objects && Array.isArray(jsonObject.objects)) {
                    stateFiles.push(jsonFile);
                } else {
                    // Regular PAE JSON file
                    const jsonBaseName = jsonFile.name.replace(/\.json$/i, '');
                    jsonContentsMap.set(jsonBaseName, jsonObject);
                }
            }
        } catch (e) {
            console.warn(`Failed to parse JSON file ${jsonFile.name}:`, e);
        }
    });

    await Promise.all(jsonLoadPromises);

    // If we found state files, load them and return early
    if (stateFiles.length > 0) {
        // Load the first state file (if multiple, use the first one)
        try {
            const stateFile = stateFiles[0];
            const jsonText = await stateFile.readAsync("text");
            const stateData = JSON.parse(jsonText);

            if (stateData.objects && Array.isArray(stateData.objects)) {
                await loadViewerState(stateData);
                return { objectsLoaded: 0, framesAdded: 0, structureCount: 0, paePairedCount: 0, isTrajectory: false };
            }
        } catch (e) {
            console.error("Failed to load state file:", e);
            setStatus(`Error loading state file: ${e.message}`, true);
            return { objectsLoaded: 0, framesAdded: 0, structureCount: 0, paePairedCount: 0, isTrajectory: false };
        }
    }

    // Handle metadata-only uploads (no structure files) - check BEFORE MSA-only
    if (structureFiles.length === 0) {
        // NOTHING LOADED YET? #viewer-container starts hidden and is shown on
        // the first structure, so this is how "the page is still empty" is
        // asked. Not a page test, despite what it used to say.
        const viewerContainer = document.getElementById('viewer-container');
        const isViewerHidden = viewerContainer && window.getComputedStyle(viewerContainer).display === 'none';

        const hasMetadata = (loadMSA && msaFiles.length > 0) ||
            (loadPAE && jsonFiles.length > 0) ||
            contactFiles.length > 0;

        if (hasMetadata && !isViewerHidden) {
            // Add metadata to existing object (only on index.html where structures exist)
            const result = await addMetadataToExistingObject({
                msaFiles: loadMSA ? msaFiles : [],
                jsonFiles: loadPAE ? jsonFiles : [],
                contactFiles,
                loadMSA,
                loadPAE
            });
            return result;
        }
    }

    // Handle MSA-only input (no structure files)
    if (structureFiles.length === 0 && msaFilesToProcess.length > 0) {
        // ...and with nothing loaded, an alignment on its own is allowed:
        // there is no structure for it to be trimmed against yet.
        const viewerContainer = document.getElementById('viewer-container');
        const isViewerHidden = viewerContainer && window.getComputedStyle(viewerContainer).display === 'none';

        if (isViewerHidden && msaFilesToProcess.length === 1) {
            // an alignment on an empty page
            const msaFile = msaFilesToProcess[0];
            await loadStandaloneMSA(msaFile);
            return {
                objectsLoaded: 0,
                framesAdded: 0,
                structureCount: 0,
                paePairedCount: 0,
                isTrajectory: false
            };
        }

        setStatus('Load a structure first, or drop a single alignment on its own', true);
        return {
            objectsLoaded: 0,
            framesAdded: 0,
            structureCount: 0,
            paePairedCount: 0,
            isTrajectory: false
        };
    }

    // If we get here and still no structure files, throw error
    if (structureFiles.length === 0) {
        throw new Error(`No structural files (*.cif, *.pdb, *.ent) found.`);
    }

    // Match JSON to structures
    function getBestJsonMatch(structBaseName, jsonMap) {
        let bestMatch = null;
        let bestScore = 0;

        const partsA = structBaseName.split(/[-_]/);

        for (const [jsonBaseName, paeJson] of jsonMap.entries()) {
            const partsB = jsonBaseName.split(/[-_]/);
            let score = 0;
            while (score < partsA.length && score < partsB.length &&
                partsA[score] === partsB[score]) score++;

            const nameHintScore = (jsonBaseName.includes("pae") ||
                jsonBaseName.includes("full_data") ||
                jsonBaseName.includes("scores") ||
                jsonBaseName.includes("aligned_error")) ? 1 : 0;

            const structModelMatch = structBaseName.match(/_model_(\d+)$/i);
            const structModelNum = structModelMatch ? structModelMatch[1] : null;

            let modelNumBonus = 0;
            if (structModelNum !== null) {
                const jsonModelMatch = jsonBaseName.match(/_(?:full_data|data|model|pae)_(\d+)$/i);
                if (jsonModelMatch && jsonModelMatch[1] === structModelNum) {
                    modelNumBonus = 100;
                }
            }

            const structRankMatch = structBaseName.match(/_rank_(\d+)_/i);
            const jsonRankMatch = jsonBaseName.match(/_rank_(\d+)_/i);

            if (structRankMatch && jsonRankMatch && structRankMatch[1] === jsonRankMatch[1]) {
                modelNumBonus += 50;
            }

            const totalScore = score * 10 + nameHintScore + modelNumBonus;

            if (totalScore > bestScore) {
                // Check if it looks like PAE data without expensive flattening
                // We just check for existence of keys here
                let hasPae = false;
                if (paeJson.pae || paeJson.predicted_aligned_error) hasPae = true;
                else if (Array.isArray(paeJson) && paeJson.length > 0 && paeJson[0].predicted_aligned_error) hasPae = true;

                if (hasPae) {
                    bestScore = totalScore;
                    bestMatch = paeJson;
                }
            }
        }

        return bestMatch;
    }

    // Process structure files
    for (const file of structureFiles) {
        try {
            const text = await file.readAsync("text");

            const baseName = cleanObjectName(file.name);

            // Find matching PAE data
            const paeJson = getBestJsonMatch(baseName, jsonContentsMap);

            let paeData = null;
            if (paeJson) {
                // If it's already a Uint8Array (from worker or optimized path), use it directly
                if (paeJson instanceof Uint8Array) {
                    paeData = paeJson;
                } else {
                    // Otherwise extract it
                    paeData = extractPaeFromJSON(paeJson);
                }
                if (paeData) paePairedCount++;
            }

            const trajectoryObjectName = loadAsFrames && structureFiles.length > 1 ?
                (groupName || cleanObjectName(structureFiles[0].name)) :
                baseName;

            const framesAdded = await buildPendingObject(
                text,
                file.name,
                paeData,
                trajectoryObjectName,
                tempBatch
            );

            overallTotalFramesAdded += framesAdded;
        } catch (e) {
            console.error(`Error processing file ${file.name}:`, e);
            setStatus(`Error processing ${file.name}: ${e.message}`, true);
        }
    }

    // Process contact files and add to objects
    for (const contactFile of contactFiles) {
        try {
            const text = await contactFile.readAsync("text");
            const contacts = parseContactsFile(text);

            if (contacts.length > 0) {
                // Try to match contact file to structure by name
                const contactBaseName = contactFile.name.replace(/\.cst$/i, '').toLowerCase();
                const matchingObject = tempBatch.find(obj => {
                    const objNameLower = obj.name.toLowerCase();
                    return objNameLower.includes(contactBaseName) ||
                        contactBaseName.includes(objNameLower) ||
                        structureFiles.some(sf => {
                            const sfBase = sf.name.replace(/\.(cif|pdb|ent)$/i, '').toLowerCase();
                            return contactBaseName.includes(sfBase) || sfBase.includes(contactBaseName);
                        });
                });

                if (matchingObject) {
                    // Clear any existing contacts and replace with new ones
                    matchingObject.contacts = contacts;
                } else if (tempBatch.length > 0) {
                    // If no match, add to last object
                    const lastObject = tempBatch[tempBatch.length - 1];
                    lastObject.contacts = contacts;
                }

                // Note: Cache will be invalidated when applyPendingObjects() processes the object
            }
        } catch (e) {
            setStatus(`Error processing contacts file ${contactFile.name}: ${e.message}`, true);
        }
    }

    if (tempBatch.length > 0) pendingObjects.push(...tempBatch);
    setStage('Drawing');
    await yieldToBrowser();
    applyPendingObjects();
    endProgress();

    // Process MSA files AFTER structures are loaded (only if Load MSA is enabled)
    if (msaFilesToProcess.length > 0 && loadMSA) {
        // Get current object name (or use first available)
        const currentObjectName = viewerApi?.renderer?.currentObjectName ||
            (viewerApi?.renderer?.objectsData &&
                Object.keys(viewerApi.renderer.objectsData).length > 0 ?
                Object.keys(viewerApi.renderer.objectsData)[0] : null);

        if (currentObjectName && viewerApi?.renderer) {
            const object = viewerApi.renderer.objectsData[currentObjectName];
            if (!object || !object.frames || object.frames.length === 0) {
                setStatus("Warning: MSA files found but no structure loaded. MSA matching skipped.", true);
            } else {
                // Extract chain sequences from first frame
                const firstFrame = object.frames[0];
                const chainSequences = MSA.extractSequences(firstFrame);

                if (Object.keys(chainSequences).length === 0) {
                    setStatus("Warning: Could not extract sequences from structure. MSA matching skipped.", true);
                } else {
                    // Parse all MSA files and extract query sequences
                    const msaDataList = [];

                    for (const msaFile of msaFilesToProcess) {
                        try {
                            const msaText = await msaFile.readAsync("text");
                            const msaData = window.MSA ? window.MSA.parseA3M(msaText) : null;

                            if (msaData && msaData.querySequence) {
                                msaDataList.push({ msaData, filename: msaFile.name });
                            }
                        } catch (e) {
                            console.error(`Failed to parse MSA file ${msaFile.name}:`, e);
                        }
                    }

                    if (msaDataList.length > 0) {
                        // Match MSAs to chains by sequence
                        const { chainToMSA, msaToChains, pairedMSAs } = matchMSAsToChains(msaDataList, chainSequences);

                        // Store MSA data in object (consolidated function)
                        const msaObj = storeMSADataInObject(object, chainToMSA, msaToChains, pairedMSAs);

                        if (msaObj && msaObj.availableChains.length > 0) {
                            // Load default chain's MSA
                            const defaultChainSeq = msaObj.chainToSequence[msaObj.defaultChain];
                            if (defaultChainSeq && msaObj.msasBySequence[defaultChainSeq]) {
                                const { msaData } = msaObj.msasBySequence[defaultChainSeq];
                                if (window.MSA) {
                                    loadMSADataIntoViewer(msaData, msaObj.defaultChain, currentObjectName);
                                    setStatus(`Loaded MSAs: ${msaObj.availableChains.length} chain(s) matched to ${Object.keys(msaObj.msasBySequence).length} unique MSA(s)`);

                                    // Map entropy from MSA
                                    if (viewerApi?.renderer && currentObjectName) {
                                        if (currentObjectName && viewerApi.renderer.objectsData[currentObjectName] && window.MSA) {
                                            // ...for everything DRAWN - see entropyForDrawn
                                            viewerApi.renderer.entropy = viewerApi.renderer.entropyForDrawn
                                                ? viewerApi.renderer.entropyForDrawn()
                                                : window.MSA.mapEntropyToStructure(viewerApi.renderer.objectsData[currentObjectName], viewerApi.renderer.currentFrame >= 0 ? viewerApi.renderer.currentFrame : 0);
                                            if (viewerApi.renderer._updateEntropyOptionVisibility) viewerApi.renderer._updateEntropyOptionVisibility();
                                        }
                                    }

                                    // Update MSA container visibility and chain selector
                                    if (window.updateMSAContainerVisibility) {
                                        window.updateMSAContainerVisibility();
                                    }
                                    if (window.updateMSAChainSelectorIndex) {
                                        window.updateMSAChainSelectorIndex();
                                    }
                                }
                            }
                        } else {
                            setStatus("Warning: No chains matched to MSA sequences.", true);
                        }
                    }
                }
            }
        }
    }

    return {
        objectsLoaded: tempBatch.length,
        framesAdded: overallTotalFramesAdded,
        paePairedCount,
        structureCount: structureFiles.length,
        isTrajectory: loadAsFrames && structureFiles.length > 1
    };
}

async function handleZipUpload(file, loadAsFrames) {
    setStatus(`Unzipping ${file.name} and collecting data...`);

    try {
        const zip = new JSZip();
        const content = await zip.loadAsync(file);

        // Group files by directory (folder)
        // Key: directory path (empty string for root), Value: array of files in that directory
        const filesByDirectory = new Map();

        content.forEach((relativePath, zipEntry) => {
            if (relativePath.startsWith('__MACOSX/') ||
                relativePath.startsWith('._') ||
                zipEntry.dir) return;

            const normalizedPath = relativePath.replace(/^\/+|\/+$/g, ''); // Remove leading/trailing slashes
            const fileName = normalizedPath.split('/').pop(); // Get just the filename

            // Check if it's a structural, JSON, or MSA file by extension
            const nameLower = fileName.toLowerCase();
            if (!nameLower.match(/\.(cif|pdb|ent|json|a3m)$/)) {
                // Not a structural, JSON, or MSA file, skip it
                return;
            }

            // Determine directory path (empty string for root)
            const dirPath = normalizedPath.includes('/')
                ? normalizedPath.substring(0, normalizedPath.lastIndexOf('/'))
                : ''; // Root directory

            const fileEntry = {
                name: fileName, // Use just the filename, not the full path
                readAsync: (type) => zipEntry.async(type)
            };

            // Group by directory
            if (!filesByDirectory.has(dirPath)) {
                filesByDirectory.set(dirPath, []);
            }
            filesByDirectory.get(dirPath).push(fileEntry);
        });

        // If no files found, throw error
        if (filesByDirectory.size === 0) {
            throw new Error(`No structural files (*.cif, *.pdb, *.ent) found.`);
        }

        // Collect all MSA files from all directories (for AF3 structure)
        const allMSAFiles = [];
        for (const [dirPath, fileList] of filesByDirectory.entries()) {
            const msaFilesInDir = fileList.filter(f => {
                const nameLower = f.name.toLowerCase();
                return nameLower.endsWith('.a3m') ||
                    nameLower.endsWith('.fasta') ||
                    nameLower.endsWith('.fa') ||
                    nameLower.endsWith('.fas') ||
                    nameLower.endsWith('.sto');
            });
            allMSAFiles.push(...msaFilesInDir);
        }

        // Determine which directories to process (for structure files)
        // Only go to subdirectories if no files found in root
        const rootFiles = filesByDirectory.get('');
        const directoriesToProcess = [];

        if (rootFiles && rootFiles.length > 0) {
            // Root has files, only process root
            directoriesToProcess.push('');
        } else {
            // Root has no files, process all subdirectories
            const subdirs = Array.from(filesByDirectory.keys()).filter(path => path !== '').sort();
            directoriesToProcess.push(...subdirs);
        }

        // If still no directories to process, throw error
        if (directoriesToProcess.length === 0) {
            throw new Error(`No structural files (*.cif, *.pdb, *.ent) found.`);
        }

        // Process each directory separately (structure files)
        let totalObjectsLoaded = 0;
        let totalFramesAdded = 0;
        let totalPaePairedCount = 0;
        let firstObjectName = null; // Track first object name for MSA association

        for (const dirPath of directoriesToProcess) {
            const fileList = filesByDirectory.get(dirPath);

            // Filter out MSA files from this directory (we'll process them separately)
            const structureFileList = fileList.filter(f => {
                const nameLower = f.name.toLowerCase();
                return !(nameLower.endsWith('.a3m') ||
                    nameLower.endsWith('.fasta') ||
                    nameLower.endsWith('.fa') ||
                    nameLower.endsWith('.fas') ||
                    nameLower.endsWith('.sto'));
            });

            // Skip if no structure files in this directory
            if (structureFileList.length === 0) continue;

            // Determine group name: use directory name if in subdirectory, otherwise use ZIP filename
            const groupName = dirPath
                ? cleanObjectName(dirPath.split('/').pop()) // Use folder name
                : cleanObjectName(file.name.replace(/\.zip$/i, '')); // Use ZIP filename for root

            // Check if this directory contains a state file (only check once for root)
            if (dirPath === '') {
                const jsonFiles = structureFileList.filter(f => f.name.toLowerCase().endsWith('.json'));
                if (jsonFiles.length > 0) {
                    // Try to load as state file first
                    try {
                        const jsonText = await jsonFiles[0].readAsync("text");
                        const stateData = JSON.parse(jsonText);
                        if (stateData.objects && Array.isArray(stateData.objects)) {
                            await loadViewerState(stateData);
                            return;
                        }
                    } catch (e) {
                        // Not a state file, continue with normal processing
                    }
                }
            }

            // Process structure files in this directory as a separate object
            const stats = await processFiles(structureFileList, loadAsFrames, groupName);

            // Track first object name for MSA association
            if (!firstObjectName && viewerApi?.renderer?.currentObjectName) {
                firstObjectName = viewerApi.renderer.currentObjectName;
            }

            totalObjectsLoaded += (stats.isTrajectory ? 1 : stats.objectsLoaded);
            totalFramesAdded += stats.framesAdded;
            totalPaePairedCount += stats.paePairedCount;
        }

        // Now process MSA files from all directories and associate with objects
        if (allMSAFiles.length > 0 && viewerApi?.renderer) {
            // Determine which object to associate MSA with
            // Use current object (last processed), or first object if available
            const targetObjectName = viewerApi.renderer.currentObjectName || firstObjectName;

            if (targetObjectName) {
                // Check if MSA loading is enabled
                const loadMSACheckbox = document.getElementById('loadMSACheckbox');
                const loadMSA = loadMSACheckbox ? loadMSACheckbox.checked : false;

                // Skip MSA loading if checkbox is disabled
                if (!loadMSA) {
                    // Continue to next section without loading MSAs
                } else {

                    // Use sequence-based matching for all MSA files (same as processFiles)
                    const object = viewerApi.renderer.objectsData[targetObjectName];
                    if (object && object.frames && object.frames.length > 0) {
                        // Extract chain sequences from first frame
                        const firstFrame = object.frames[0];
                        const chainSequences = MSA.extractSequences(firstFrame);

                        if (Object.keys(chainSequences).length > 0) {
                            // Parse all MSA files and extract query sequences
                            const msaDataList = [];

                            for (const msaFile of allMSAFiles) {
                                try {
                                    const msaText = await msaFile.readAsync("text");
                                    const msaData = window.MSA ? window.MSA.parseA3M(msaText) : null;

                                    if (msaData && msaData.querySequence) {
                                        msaDataList.push({ msaData, filename: msaFile.name });
                                    }
                                } catch (e) {
                                    console.error(`Failed to parse MSA file ${msaFile.name}:`, e);
                                }
                            }

                            if (msaDataList.length > 0) {
                                // Match MSAs to chains by sequence
                                const { chainToMSA, msaToChains, pairedMSAs } = matchMSAsToChains(msaDataList, chainSequences);

                                // Store MSA data in object (consolidated function)
                                const msaObj = storeMSADataInObject(object, chainToMSA, msaToChains, pairedMSAs);

                                if (msaObj && msaObj.availableChains.length > 0) {
                                    // Load default chain's MSA
                                    const defaultChainSeq = msaObj.chainToSequence[msaObj.defaultChain];
                                    if (defaultChainSeq && msaObj.msasBySequence[defaultChainSeq]) {
                                        const { msaData } = msaObj.msasBySequence[defaultChainSeq];
                                        if (window.MSA) {
                                            loadMSADataIntoViewer(msaData, msaObj.defaultChain, targetObjectName);
                                            setStatus(`Loaded MSAs: ${msaObj.availableChains.length} chain(s) matched to ${Object.keys(msaObj.msasBySequence).length} unique MSA(s)`);

                                            // Update MSA container visibility and chain selector
                                            if (window.updateMSAContainerVisibility) {
                                                window.updateMSAContainerVisibility();
                                            }
                                            if (window.updateMSAChainSelectorIndex) {
                                                window.updateMSAChainSelectorIndex();
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    } else {
                        // No structure loaded yet - parse first MSA for immediate display
                        const firstMSAFile = allMSAFiles[0];
                        if (firstMSAFile) {
                            try {
                                const msaText = await firstMSAFile.readAsync("text");
                                const msaData = window.MSA ? window.MSA.parseA3M(msaText) : null;
                                if (msaData && window.MSA) {
                                    window.MSA.setMSAData(msaData);
                                    setStatus(`Loaded MSA from ${firstMSAFile.name}. Load structure to match to chains.`);
                                }
                            } catch (e) {
                                console.error(`Failed to parse MSA file:`, e);
                            }
                        }
                    }
                }
            } // Close else block for loadMSA check
        }

        // Update status with totals
        const paeMessage = totalPaePairedCount > 0 ?
            ` (${totalPaePairedCount} PAE matrices paired)` : '';

        setStatus(loadSummary(totalObjectsLoaded > 1
            ? `${totalObjectsLoaded} objects${paeMessage}`
            : (paeMessage ? paeMessage.trim().replace(/[()]/g, '') : '')));
    } catch (e) {
        console.error("ZIP processing failed:", e);
        setStatus(`Error processing ZIP file: ${file.name}. ${e.message}`, true);
    }
}

function handleFileUpload(event) {
    const files = event.target.files ||
        (event.dataTransfer ? event.dataTransfer.files : null);
    if (!files || files.length === 0) return;

    const loadAsFramesCheckbox = document.getElementById('loadAsFramesCheckbox');
    const loadAsFrames = loadAsFramesCheckbox.checked;

    const zipFiles = [];
    const looseFiles = [];
    const csvFiles = [];

    for (const file of files) {
        if (file.name.toLowerCase().endsWith('.zip')) {
            zipFiles.push(file);
        } else if (file.name.toLowerCase().endsWith('.csv')) {
            csvFiles.push(file);
        } else {
            looseFiles.push({
                name: file.name,
                readAsync: (type) => file.text()
            });
        }
    }

    setStatus(`Processing ${files.length} selected files...`);

    if (zipFiles.length > 0) {
        handleZipUpload(zipFiles[0], loadAsFrames);
        if (zipFiles.length > 1) {
            setStatus(`Loaded ${zipFiles[0].name}. Please upload one ZIP at a time.`, true);
        }
        return;
    }

    if (looseFiles.length > 0) {
        (async () => {
            try {
                const stats = await processFiles(looseFiles, loadAsFrames);

                // ...AND SEVERAL STRUCTURES AT ONCE MEANS SEVERAL ON SCREEN.
                // With "Load as Frames" off - which is the default - each file
                // becomes its own object, and showing one of four reads as
                // three failures. Multi is the mode that shows them all, so a
                // drop that produced more than one object turns it on. Only on
                // a real multi-object load: a single structure must not flip a
                // mode nobody asked for.
                if (!loadAsFrames && stats && stats.objectsLoaded > 1
                    && typeof showAllObjectsMulti === 'function') {
                    showAllObjectsMulti();
                }

                // If processFiles returned early due to state file, stats will indicate it
                if (stats.objectsLoaded === 0 && stats.framesAdded === 0 &&
                    looseFiles.some(f => f.name.toLowerCase().endsWith('.py2dmol.json') ||
                        f.name.toLowerCase().endsWith('.json'))) {
                    // State file was loaded, status already set by loadViewerState
                    return;
                }

                const objectsLoaded = stats.isTrajectory ? 1 : stats.objectsLoaded;
                const sourceName = looseFiles.length > 1 ?
                    `${looseFiles.length} files` : looseFiles[0].name;
                const paeMessage = stats.paePairedCount > 0 ?
                    ` (${stats.paePairedCount}/${stats.structureCount} PAE matrices paired)` : '';

                setStatus(loadSummary(objectsLoaded > 1
                    ? `${objectsLoaded} objects${paeMessage}`
                    : (paeMessage ? paeMessage.trim().replace(/[()]/g, '') : '')));

                // Process CSV files after structure files are loaded
                if (csvFiles.length > 0) {
                    processCSVFiles(csvFiles);
                }
            } catch (e) {
                console.error("Loose file processing failed:", e);
                setStatus(`Error processing loose files: ${e.message}`, true);
            }
        })();
    } else if (csvFiles.length > 0) {
        // Only CSV files uploaded, process them directly
        processCSVFiles(csvFiles);
    }
}

// Process CSV files for scatter plot
function processCSVFiles(csvFiles) {
    if (csvFiles.length === 0) return;

    // Process first CSV file (ignore additional ones)
    const csvFile = csvFiles[0];
    const reader = new FileReader();

    reader.onload = (e) => {
        try {
            const csvText = e.target.result;
            parseAndLoadScatterData(csvText);

            if (csvFiles.length > 1) {
                setStatus(`Loaded scatter data from ${csvFile.name}. Additional CSV files ignored.`);
            } else {
                setStatus(`Loaded scatter data from ${csvFile.name}`);
            }
        } catch (error) {
            console.error("Error loading CSV:", error);
            setStatus(`Error loading CSV: ${error.message}`, true);
        }
    };

    reader.readAsText(csvFile);
}

// ============================================================================
// DRAG AND DROP
// ============================================================================

function initDragAndDrop() {
    const globalDropOverlay = document.getElementById('global-drop-overlay');
    const fileUploadInput = document.getElementById('file-upload');
    let dragCounter = 0;

    document.body.addEventListener('dragenter', (e) => {
        preventDefaults(e);
        if (dragCounter === 0) {
            globalDropOverlay.style.display = 'flex';
        }
        dragCounter++;
    }, false);

    document.body.addEventListener('dragleave', (e) => {
        preventDefaults(e);
        dragCounter--;
        if (dragCounter === 0 || e.relatedTargEt === null) {
            globalDropOverlay.style.display = 'none';
        }
    }, false);

    document.body.addEventListener('drop', (e) => {
        preventDefaults(e);
        dragCounter = 0;
        globalDropOverlay.style.display = 'none';
        const dt = e.dataTransfer;
        if (dt.files.length > 0) {
            handleFileUpload({ target: { files: dt.files } });
        }
    }, false);

    document.body.addEventListener('dragover', preventDefaults, false);
}

function preventDefaults(e) {
    e.preventDefault();
    e.stopPropagation();
}

