// ============================================================================
// src/app/msa.js
// --------------
// AI Context: STANDALONE WEB APP MSA UI & SEQUENCE MATCHING HELPERS
// Split out of src/app/main.js; shares global classic-script scope.
// ============================================================================

// MSA viewer callbacks are now set up in initializeApp() after viewerApi is initialized

/**
 * Initialize common MSA viewer UI components (sliders, buttons, checkboxes)
 * Shared with the MSA panel
 */
function initializeMSACommon() {
    const msaContainer = document.getElementById('msa-buttons');
    const msaModeSelect = document.getElementById('msaModeSelect');
    const coverageSlider = document.getElementById('coverageSlider');
    const coverageValue = document.getElementById('coverageValue');
    const identitySlider = document.getElementById('identitySlider');
    const identityValue = document.getElementById('identityValue');

    // MSA viewer will be shown/hidden based on whether MSA data exists
    // Container starts hidden, will be shown when MSA data is loaded

    // Initialize coverage slider
    if (coverageSlider && coverageValue) {
        // Set initial value (75% = 0.75) if MSA is available
        if (window.MSA && window.MSA.getCoverageCutoff) {
            const initialCutoff = window.MSA.getCoverageCutoff();
            coverageSlider.value = Math.round(initialCutoff * 100);
            coverageValue.textContent = Math.round(initialCutoff * 100) + '%';
        } else {
            coverageSlider.value = 75;
            coverageValue.textContent = '75%';
        }

        // Update value display and apply filter
        const applyCoverageFilter = () => {
            const value = parseInt(coverageSlider.value);
            coverageValue.textContent = value + '%';
            const cutoff = value / 100;
            if (window.MSA?.setCoverageCutoff) {
                try {
                    window.MSA.setCoverageCutoff(cutoff);
                    if (updateMSASequenceCount) {
                        updateMSASequenceCount();
                    }
                } catch (error) {
                    console.error('Error applying coverage filter:', error);
                }
            }
        };

        // Update display during drag
        coverageSlider.addEventListener('input', () => {
            const value = parseInt(coverageSlider.value);
            coverageValue.textContent = value + '%';
        });

        // Apply filter when user releases slider
        coverageSlider.addEventListener('mouseup', applyCoverageFilter);
        coverageSlider.addEventListener('touchend', applyCoverageFilter);
        coverageSlider.addEventListener('change', applyCoverageFilter);
    }

    // Initialize identity slider
    if (identitySlider && identityValue) {
        // Set initial value (15% = 0.15) if MSA is available
        if (window.MSA && window.MSA.getIdentityCutoff) {
            const initialCutoff = window.MSA.getIdentityCutoff();
            identitySlider.value = Math.round(initialCutoff * 100);
            identityValue.textContent = Math.round(initialCutoff * 100) + '%';
        } else {
            identitySlider.value = 15;
            identityValue.textContent = '15%';
        }

        // Update value display and apply filter
        const applyIdentityFilter = () => {
            const value = parseInt(identitySlider.value);
            identityValue.textContent = value + '%';
            const cutoff = value / 100;
            if (window.MSA?.setIdentityCutoff) {
                try {
                    window.MSA.setIdentityCutoff(cutoff);
                    if (updateMSASequenceCount) {
                        updateMSASequenceCount();
                    }
                } catch (error) {
                    console.error('Error applying identity filter:', error);
                }
            }
        };

        // Update display during drag
        identitySlider.addEventListener('input', () => {
            const value = parseInt(identitySlider.value);
            identityValue.textContent = value + '%';
        });

        // Apply filter when user releases slider
        identitySlider.addEventListener('mouseup', applyIdentityFilter);
        identitySlider.addEventListener('touchend', applyIdentityFilter);
        identitySlider.addEventListener('change', applyIdentityFilter);
    }

    // Handle MSA mode dropdown selection
    const msaSortContainer = document.getElementById('msaSortContainer');
    const msaSortCheckbox = document.getElementById('msaSortCheckbox');
    const logoBitScoreContainer = document.getElementById('logoBitScoreContainer');
    const logoBitScoreCheckbox = document.getElementById('logoBitScoreCheckbox');
    const msaSaveContainer = document.getElementById('msaSaveContainer');
    const logoSaveContainer = document.getElementById('logoSaveContainer');
    const pssmSaveContainer = document.getElementById('pssmSaveContainer');
    const msaSaveFastaButton = document.getElementById('msaSaveFastaButton');
    const logoSaveSvgButton = document.getElementById('logoSaveSvgButton');
    const pssmSaveSvgButton = document.getElementById('pssmSaveSvgButton');
    const pssmSaveCsvButton = document.getElementById('pssmSaveCsvButton');

    // Set initial button visibility based on default mode (MSA)
    if (msaSaveContainer) {
        msaSaveContainer.style.display = 'flex';
    }
    if (logoSaveContainer) {
        logoSaveContainer.style.display = 'none';
    }
    if (pssmSaveContainer) {
        pssmSaveContainer.style.display = 'none';
    }
    if (msaSortContainer) {
        msaSortContainer.style.display = 'flex'; // Show sort checkbox for MSA mode
    }

    if (msaModeSelect && window.MSA) {
        // Set initial value
        const initialMode = window.MSA.getMSAMode ? window.MSA.getMSAMode() : 'msa';
        msaModeSelect.value = initialMode;

        // Handle mode change
        msaModeSelect.addEventListener('change', (e) => {
            const mode = e.target.value;
            if (window.MSA) {
                window.MSA.setMSAMode(mode);
            }

            // Show/hide sort checkbox for MSA mode
            if (msaSortContainer) {
                msaSortContainer.style.display = (mode === 'msa') ? 'flex' : 'none';
            }

            // Show/hide bit-score checkbox for logo mode
            if (logoBitScoreContainer) {
                logoBitScoreContainer.style.display = (mode === 'logo') ? 'flex' : 'none';
            }

            // Show/hide save buttons based on mode
            if (msaSaveContainer) {
                msaSaveContainer.style.display = (mode === 'msa') ? 'flex' : 'none';
            }
            if (logoSaveContainer) {
                logoSaveContainer.style.display = (mode === 'logo') ? 'flex' : 'none';
            }
            if (pssmSaveContainer) {
                pssmSaveContainer.style.display = (mode === 'pssm') ? 'flex' : 'none';
            }
        });

        // Show/hide bit-score checkbox based on initial mode
        if (logoBitScoreContainer) {
            logoBitScoreContainer.style.display = initialMode === 'logo' ? 'flex' : 'none';
        }
    }

    // Wire up save button event listeners
    if (msaSaveFastaButton && window.MSA) {
        msaSaveFastaButton.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (window.MSA.saveMSAAsFasta) {
                window.MSA.saveMSAAsFasta();
            }
        });
    }

    if (logoSaveSvgButton && window.MSA) {
        logoSaveSvgButton.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (window.MSA.saveLogoAsSvg) {
                window.MSA.saveLogoAsSvg();
            }
        });
    }

    if (pssmSaveSvgButton && window.MSA) {
        pssmSaveSvgButton.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (window.MSA.savePSSMAsSvg) {
                window.MSA.savePSSMAsSvg();
            }
        });
    }

    if (pssmSaveCsvButton && window.MSA) {
        pssmSaveCsvButton.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (window.MSA.savePSSMAsCsv) {
                window.MSA.savePSSMAsCsv();
            }
        });
    }

    if (msaSortCheckbox) {
        msaSortCheckbox.addEventListener('change', (e) => {
            if (window.MSA) {
                window.MSA.setSortSequences(e.target.checked);
            }
        });
    }

    // Handle bit-score checkbox
    if (logoBitScoreCheckbox && window.MSA) {
        // Set initial value (checked = true = bit-score mode)
        logoBitScoreCheckbox.checked = window.MSA.getUseBitScore ? window.MSA.getUseBitScore() : true;

        // Handle checkbox change
        logoBitScoreCheckbox.addEventListener('change', (e) => {
            const useBitScore = e.target.checked;
            if (window.MSA.setUseBitScore) {
                window.MSA.setUseBitScore(useBitScore);
            }
        });
    }

    // Function to update MSA sequence count display
    function updateMSASequenceCount() {
        const sequenceCountEl = document.getElementById('msaSequenceCount');
        if (sequenceCountEl && window.MSA && window.MSA.getSequenceCounts) {
            const counts = window.MSA.getSequenceCounts();
            if (counts && counts.total > 0) {
                sequenceCountEl.textContent = `${counts.filtered} / ${counts.total}`;
            } else {
                sequenceCountEl.textContent = '-';
            }
        }
    }

    // Store globally so it can be called from applySelectionToMSA
    window.updateMSASequenceCount = updateMSASequenceCount;

    return { updateMSASequenceCount };
}

// Standalone MSA viewer initialization removed - now uses unified code path with index.html

/**
 * Load an MSA on its own, with no structure.
 *
 * Reachable on index.html: #viewer-container starts display:none and stays
 * that way until something is loaded, so dropping an alignment first lands
 * here. The comments used to attribute this to msa.html, which is gone - and
 * which nearly got this deleted with it.
 * @param {File} file - MSA file to load
 */
async function loadStandaloneMSA(file) {
    const fileName = file.name.toLowerCase();
    const isA3M = fileName.endsWith('.a3m');
    const isFasta = fileName.endsWith('.fasta') || fileName.endsWith('.fa') || fileName.endsWith('.fas');
    const isSTO = fileName.endsWith('.sto');

    if (!isA3M && !isFasta && !isSTO) {
        setStatus('Please upload an A3M (.a3m), FASTA (.fasta, .fa, .fas), or STO (.sto) file', true);
        return;
    }

    try {
        // Use readAsync method from file wrapper
        const msaText = await file.readAsync('text');

        let msaData = null;
        if (isA3M && window.MSA && window.MSA.parseA3M) {
            msaData = window.MSA.parseA3M(msaText);
        } else if (isFasta && window.MSA && window.MSA.parseFasta) {
            msaData = window.MSA.parseFasta(msaText);
        } else if (isSTO && window.MSA && window.MSA.parseSTO) {
            msaData = window.MSA.parseSTO(msaText);
        }

        if (msaData && msaData.querySequence) {
            window.MSA.setMSAData(msaData, null);
            setStatus(`Loaded MSA: ${msaData.sequences.length} sequences, length ${msaData.queryLength}`);

            // Update sequence count
            const sequenceCountEl = document.getElementById('msaSequenceCount');
            if (sequenceCountEl && window.MSA && window.MSA.getSequenceCounts) {
                const counts = window.MSA.getSequenceCounts();
                if (counts) {
                    sequenceCountEl.textContent = `${counts.filtered} / ${counts.total}`;
                }
            }

            // Show MSA viewer container
            const msaContainer = document.getElementById('msa-buttons');
            if (msaContainer) {
                msaContainer.style.display = 'block';
            }
            showMSACanvasContainers();
        } else {
            setStatus('Failed to parse MSA file', true);
            throw new Error('Failed to parse MSA file');
        }
    } catch (error) {
        console.error('Error loading MSA:', error);
        setStatus('Error loading MSA file: ' + error.message, true);
        throw error;
    }
}

/**
 * Fetch MSA from AlphaFold DB by UniProt ID
 * @param {string} uniprotId - UniProt ID
 * @param {string} originalId - Original ID (for error messages)
 * @returns {Promise<string>} - MSA text content
 */
async function fetchMSAFromAlphaFold(uniprotId, originalId = null) {
    setStatus(`Fetching MSA for ${uniprotId} from AlphaFold DB...`);

    const msaUrl = `https://alphafold.ebi.ac.uk/files/msa/AF-${uniprotId}-F1-msa_v6.a3m`;

    const response = await fetch(msaUrl);
    if (!response.ok) {
        if (response.status === 404) {
            const idDisplay = originalId ? `PDB ${originalId} (UniProt ${uniprotId})` : `UniProt ID ${uniprotId}`;
            throw new Error(`MSA not found for ${idDisplay}. The structure may not be available in AlphaFold DB.`);
        }
        throw new Error(`Failed to fetch MSA (HTTP ${response.status})`);
    }

    const msaText = await response.text();

    if (!msaText || msaText.trim().length === 0) {
        throw new Error('Empty MSA file received');
    }

    return msaText;
}

// loadMSADataIntoViewerStandalone removed - using unified code path

// handleMSAFetch removed - using unified handleFetch code path

// handleMSAFileUpload removed - using unified file upload code path

// initMSADragAndDrop removed - using unified drag and drop code path

// setupMSAPageEventListeners removed - using unified event listeners from index.html code path

// MSA viewer initialization is now unified with index.html


/**
 * Initialize MSA viewer for index.html (integrated with structure viewer)
 */
function initializeMSAIndex() {
    const common = initializeMSACommon();
    const { updateMSASequenceCount } = common;

    const msaChainSelect = document.getElementById('msaChainSelect');
    const msaContainer = document.getElementById('msa-buttons');

    // Chain selector for single chain support (first pass)
    if (msaChainSelect && window.MSA && viewerApi?.renderer) {
        // Update chain selector when object changes
        function updateMSAChainSelectorIndex() {
            const objectName = viewerApi.renderer.currentObjectName;
            if (!objectName) {
                msaChainSelect.style.display = 'none';
                return;
            }

            const obj = viewerApi.renderer.objectsData[objectName];
            if (!obj || !obj.frames || obj.frames.length === 0) {
                msaChainSelect.style.display = 'none';
                return;
            }

            // New sequence-based structure: group chains by MSA sequence (homo-oligomers)
            if (obj.msa && obj.msa.msasBySequence && obj.msa.chainToSequence) {
                // Build chain groups from msaToChains (if available) or from msasBySequence
                const chainGroups = {}; // chainKey -> {chains: [chainId, ...], querySeq: string}

                // Use msaToChains if available, otherwise build from msasBySequence
                const msaToChains = obj.msa.msaToChains || {};

                if (Object.keys(msaToChains).length > 0) {
                    // Use msaToChains to group chains
                    for (const [querySeq, chains] of Object.entries(msaToChains)) {
                        if (chains && chains.length > 0) {
                            const chainKey = groupKeyFor(querySeq, chains);
                            chainGroups[chainKey] = {
                                chains: chains.sort(),
                                querySeq: querySeq
                            };
                        }
                    }
                } else {
                    // Build from msasBySequence (fallback)
                    for (const [querySeq, msaEntry] of Object.entries(obj.msa.msasBySequence)) {
                        const chainsForMSA = [];
                        for (const [cid, seq] of Object.entries(obj.msa.chainToSequence || {})) {
                            if (seq === querySeq) {
                                chainsForMSA.push(cid);
                            }
                        }
                        if (chainsForMSA.length > 0) {
                            const chainKey = groupKeyFor(querySeq, chainsForMSA);
                            chainGroups[chainKey] = {
                                chains: chainsForMSA.sort(),
                                querySeq: querySeq
                            };
                        }
                    }
                }

                const chainGroupKeys = Object.keys(chainGroups).sort();

                if (chainGroupKeys.length > 1 || (chainGroupKeys.length === 1 && chainGroups[chainGroupKeys[0]].chains.length > 1)) {
                    // Multiple chain groups or single group with multiple chains - show selector
                    msaChainSelect.innerHTML = '';
                    chainGroupKeys.forEach(chainKey => {
                        const option = document.createElement('option');
                        option.value = chainKey;
                        const { chains, querySeq } = chainGroups[chainKey];
                        const entry = obj.msa.msasBySequence[querySeq];
                        const label = chains.length > 1 ? chains.join('') : chains[0]; // "AC" or "A"
                        // A PAIRED ALIGNMENT SAYS SO, because it covers the same
                        // chains as a per-chain one would and the letters alone
                        // cannot tell them apart.
                        option.textContent = entry?.paired ? `${chains.join('+')} paired` : label;
                        msaChainSelect.appendChild(option);
                    });

                    // Set default selection to first group or current chain's group
                    const preferredKey = obj.msa.defaultQuery && chainGroupKeys.find(
                        (key) => chainGroups[key].querySeq === obj.msa.defaultQuery);
                    const defaultChain = obj.msa.defaultChain || (obj.msa.availableChains && obj.msa.availableChains[0]);
                    if (preferredKey) {
                        msaChainSelect.value = preferredKey;
                    } else if (defaultChain) {
                        // Find which group contains this chain
                        const selectedGroup = chainGroupKeys.find(key => chainGroups[key].chains.includes(defaultChain));
                        if (selectedGroup) {
                            msaChainSelect.value = selectedGroup;
                        } else {
                            msaChainSelect.value = chainGroupKeys[0];
                        }
                    } else {
                        msaChainSelect.value = chainGroupKeys[0];
                    }

                    msaChainSelect.style.display = 'block';
                } else {
                    // Single chain group with single chain - hide selector
                    msaChainSelect.style.display = 'none';
                }
            } else {
                msaChainSelect.style.display = 'none';
            }
        }

        // Handle chain selection change
        msaChainSelect.addEventListener('change', (e) => {
            const chainKey = e.target.value;
            if (!chainKey) return;

            const objectName = viewerApi.renderer.currentObjectName;
            if (!objectName) return;

            const obj = viewerApi.renderer.objectsData[objectName];
            if (!obj || !obj.msa) return;

            // 🔴 THE OPTION NAMES THE ALIGNMENT, NOT THE CHAINS IT COVERS.
            // This read `chainKey[0]` and looked the chain up in
            // `chainToSequence`, which holds ONE alignment per chain - so a
            // chain with both its own alignment and a paired one could only
            // ever reach whichever of them that map happened to hold, and
            // picking the other entry in the dropdown silently reloaded the
            // same MSA. The key resolves to the alignment directly.
            if (obj.msa.msasBySequence) {
                const querySeq = querySeqForGroupKey(obj.msa, chainKey);
                const msaEntry = querySeq && obj.msa.msasBySequence[querySeq];
                if (msaEntry) {
                    const { msaData } = msaEntry;
                    const firstChain = (msaEntry.chains && msaEntry.chains[0]) || chainKey[0];
                    // Load the MSA. For a paired alignment the active chain is
                    // only where its blocks start; the blocks name the rest.
                    window.MSA.setMSAData(msaData, firstChain);

                    obj.msa.defaultChain = firstChain;

                    // Update renderer for selected chain key
                    viewerApi.renderer.reloadDrawn();
                }
            }
        });

        // Update chain selector when object changes
        // Store update function globally so it can be called from other places
        window.updateMSAChainSelectorIndex = updateMSAChainSelectorIndex;

        // Initial update
        updateMSAChainSelectorIndex();
    }

    // Show/hide MSA container based on whether MSA data exists and load MSA when switching objects
    function updateMSAContainerVisibility() {
        if (!msaContainer) return;

        const objectName = viewerApi?.renderer?.currentObjectName;
        if (!objectName) {
            msaContainer.style.display = 'none';
            return;
        }

        const obj = viewerApi.renderer.objectsData[objectName];
        if (!obj) {
            msaContainer.style.display = 'none';
            clearMSAState();
            return;
        }

        if (!obj.msa) {
            msaContainer.style.display = 'none';
            clearMSAState();
            return;
        }

        // Determine which MSA to load (handle both old and new formats)
        let msaToLoad = null;
        let chainId = null;
        let hasMSA = false;

        // New sequence-based structure
        if (obj.msa.msasBySequence && obj.msa.chainToSequence && obj.msa.availableChains) {
            // Use default chain or first available
            const targetChain = obj.msa.defaultChain ||
                (obj.msa.availableChains.length > 0 ? obj.msa.availableChains[0] : null);

            // A paired alignment opens first when there is one - see defaultQuery.
            const preferred = obj.msa.defaultQuery
                && obj.msa.msasBySequence[obj.msa.defaultQuery];
            if (preferred) {
                msaToLoad = preferred.msaData;
                chainId = (preferred.chains && preferred.chains[0]) || targetChain;
                hasMSA = !!msaToLoad;
            } else if (targetChain && obj.msa.chainToSequence[targetChain]) {
                const querySeq = obj.msa.chainToSequence[targetChain];
                const msaEntry = obj.msa.msasBySequence[querySeq];

                if (msaEntry) {
                    msaToLoad = msaEntry.msaData;
                    chainId = targetChain;
                    hasMSA = !!msaToLoad;
                }
            }
        }

        if (hasMSA && msaToLoad && window.MSA) {
            // Show container and view
            // Clear any existing MSA viewer state/DOM to avoid stale canvases or modes
            clearMSAState();
            msaContainer.style.display = 'block';

            // Force a layout recalculation to ensure container dimensions are available
            void msaContainer.offsetWidth; // Force reflow

            // Load MSA data into viewer (this will update the display)
            loadMSADataIntoViewer(msaToLoad, chainId, objectName);

            // Apply current object's selection to MSA (refilter based on selection state)
            // This ensures the MSA is filtered correctly when switching objects
            // Selection state is already restored by _switchToObject() before this is called
            applySelectionToMSA();

            // Remap entropy if entropy mode is active (after MSA is loaded)
            refreshEntropyColors();
        } else {
            // Hide MSA container if no MSA for this object
            msaContainer.style.display = 'none';
            clearMSAState();

        }
    }

    // Update container visibility when object changes
    if (viewerApi && viewerApi.renderer) {
        // Store update function globally
        window.updateMSAContainerVisibility = updateMSAContainerVisibility;

        // Initial update
        updateMSAContainerVisibility();
    }

    // Update sequence count when MSA data is set
    if (window.MSA && window.MSA.setMSAData) {
        const originalSetMSAData = window.MSA.setMSAData;
        // Only wrap if not already wrapped
        if (!originalSetMSAData._indexHtmlWrapped) {
            window.MSA.setMSAData = function (data, chainId) {
                originalSetMSAData.call(this, data, chainId);
                updateMSASequenceCount();
            };
            window.MSA.setMSAData._indexHtmlWrapped = true;
        }

        // Initial update
        updateMSASequenceCount();
    }
}

// Initialize the MSA viewer
// Check if we're on index.html by looking for index.html-specific elements
const isIndexHTML = document.getElementById('fetch-id') !== null && document.getElementById('fetch-uniprot-id') === null;
if (isIndexHTML) {
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initializeMSAIndex);
    } else {
        initializeMSAIndex();
    }
}

// MSA viewer callbacks are set up in initializeApp() after viewerApi is initialized

// ============================================================================
// FILE UPLOAD & BATCH PROCESSING
// ============================================================================

// ============================================================================
// MSA SEQUENCE-BASED MATCHING HELPERS (Global scope for reuse)
// ============================================================================


/**
 * Compare two sequences
 * Query sequence has no gaps (removed during MSA parsing)
 * @param {string} msaQuerySequence - Query sequence from MSA (no gaps)
 * @param {string} pdbChainSequence - Sequence from PDB chain (no gaps)
 * @returns {boolean} - True if sequences match
 */
/**
 * Where each chain's residues sit inside a CONCATENATED query, or null.
 *
 * 🔴 A PAIRED MSA IS ONE ALIGNMENT WHOSE QUERY IS SEVERAL CHAINS. That is the
 * whole of the difference, and it is why `sequencesMatch` cannot see one: it
 * refuses anything more than 10% off a single chain's length, so an A+B query
 * matched no chain, the alignment was dropped, and the only way to show it was
 * to cut it back into per-chain pieces - which throws the pairing away, since
 * row s means "one organism, both chains" and that statement lives ACROSS the
 * boundary.
 *
 * Chains are anchored in order with indexOf from a moving cursor, rather than
 * by adding up their lengths. Two things fall out of that and both matter: a
 * homo-oligomer works (the cursor is past the first copy when the second is
 * sought, so A and B anchor at their own offsets), and a structure missing its
 * terminal residues still anchors, with the unmodelled columns left outside the
 * anchor and mapping to no residue.
 *
 * The BLOCKS are contiguous and cover every column - a boundary is drawn at the
 * first modelled residue of the chain that follows - while `seqStart`/`length`
 * record the anchor itself, which is what a column-to-residue walk needs. A
 * single chain is not a pairing and returns null.
 *
 * @param {string} query           the MSA's gap-free query sequence
 * @param {Object} chainSequences  chainId -> sequence, in structure order
 * @returns {{chain: string, start: number, end: number, seqStart: number,
 *   length: number}[]|null}
 */
/**
 * The MSA picker's option value: the chains, and which alignment over them.
 *
 * The chain letters alone were the key, and with a paired alignment they stop
 * being unique - a homodimer's per-chain MSA and its paired MSA both cover A
 * and B, so one silently overwrote the other in the group map and the dropdown
 * offered a single option for two different pictures. The suffix is the whole
 * fix; `querySeqForGroupKey` reads it back.
 */
function groupKeyFor(querySeq, chains) {
    const letters = [...chains].sort().join('');
    return `${letters}:${querySeq.length}`;
}

/** The alignment a picker option stands for. */
function querySeqForGroupKey(msaObj, chainKey) {
    if (!msaObj || !chainKey) return null;
    const [letters, widthText] = chainKey.split(':');
    const width = Number(widthText);
    for (const [querySeq, entry] of Object.entries(msaObj.msasBySequence || {})) {
        const chains = entry.chains || [];
        if ([...chains].sort().join('') !== letters) continue;
        if (Number.isFinite(width) && querySeq.length !== width) continue;
        return querySeq;
    }
    // A key from before the suffix existed, or a group built from
    // chainToSequence: fall back to the chain it names.
    const first = letters[0];
    return (first && msaObj.chainToSequence) ? msaObj.chainToSequence[first] : null;
}

/**
 * Is this one of the AlphaFold 3 server's alignment files, and which half?
 *
 * A download names them `<job>_paired_msa_chains_a.a3m` and
 * `<job>_unpaired_msa_chains_a.a3m`, one pair per chain. The `chains_x` suffix
 * is NOT read: a file's chain is decided by matching its query against the
 * structure, which is how every other alignment here finds its chain and
 * cannot disagree with the letters the server chose.
 */
function af3ServerMSARole(filename) {
    const match = /_(un)?paired_msa_chains?_[a-z0-9_]+\.a3m$/i.exec(filename || '');
    if (!match) return null;
    return match[1] ? 'unpaired' : 'paired';
}

/**
 * The AF3 server's four files as ONE paired alignment, or null.
 *
 * 🔴 ITS PAIRED FILES ARE NOT ROW-ALIGNED, which is the whole reason this
 * exists. `paired_msa_chains_a.a3m` and `..._b.a3m` are the raw all-seqs
 * searches - on one real two-chain job, 1,849 rows and 933, with different
 * species from the first row down - so row s of one is not row s of the other
 * and they cannot simply be laid side by side. The pairing lives in the
 * HEADERS, and `MSA.combinePairedAlignments` recovers it the way AlphaFold's
 * own featuriser does. Reading them as two separate per-chain alignments, which
 * is what happened before, loses it entirely.
 *
 * Only files named this way are combined. Two alignments a reader happens to
 * upload for two chains are NOT paired on a guess: pairing rows that were never
 * searched as a pair would invent a picture rather than show one.
 */
function af3ServerPairedMSA(msaDataList, chainSequences) {
    if (!window.MSA?.combinePairedAlignments) return null;
    const named = msaDataList
        .map((entry) => ({ ...entry, role: af3ServerMSARole(entry.filename) }))
        .filter((entry) => entry.role && entry.msaData?.querySequence);
    if (named.length < 2) return null;

    const perChain = [];
    for (const [chainId, chainSequence] of Object.entries(chainSequences)) {
        const forChain = named.filter((entry) =>
            sequencesMatch(entry.msaData.querySequence.toUpperCase(), chainSequence));
        if (forChain.length === 0) continue;
        const of = (role) => forChain.find((entry) => entry.role === role)?.msaData || null;
        perChain.push({ chain: chainId, paired: of('paired'), unpaired: of('unpaired') });
    }
    if (perChain.length < 2) return null;

    const combined = window.MSA.combinePairedAlignments(perChain);
    if (!combined) return null;
    // THE PAIRED VIEW IS THE PAIRED ROWS. Each chain's own alignment is already
    // registered from these same files, so the unpaired half is one entry away.
    const paired = window.MSA.pairedRowsOnly(combined);
    MSA.computeMSAProperties(paired);
    return { msaData: paired, filename: 'paired', chainBlocks: paired.chainBlocks };
}

function splitQueryIntoChainBlocks(query, chainSequences) {
    if (!query || !chainSequences) return null;
    const entries = Object.entries(chainSequences)
        .filter(([, seq]) => seq && seq.length > 0);
    if (entries.length < 2) return null;

    const upper = query.toUpperCase();
    const anchors = [];
    let cursor = 0;
    for (const [chainId, chainSequence] of entries) {
        const at = upper.indexOf(chainSequence.toUpperCase(), cursor);
        if (at < 0) return null;
        anchors.push({ chain: chainId, seqStart: at, length: chainSequence.length });
        cursor = at + chainSequence.length;
    }

    // A query that is one chain's worth of columns is not a concatenation,
    // however many chains happened to anchor inside it.
    if (cursor > upper.length) return null;

    return anchors.map((anchor, i) => ({
        chain: anchor.chain,
        start: i === 0 ? 0 : anchors[i].seqStart,
        end: i === anchors.length - 1 ? upper.length : anchors[i + 1].seqStart,
        seqStart: anchor.seqStart,
        length: anchor.length
    }));
}

function sequencesMatch(msaQuerySequence, pdbChainSequence) {
    if (!msaQuerySequence || !pdbChainSequence) return false;

    // Query sequence has no gaps, so direct comparison
    const msaSequence = msaQuerySequence.toUpperCase();
    const pdbSequence = pdbChainSequence.toUpperCase();

    // Exact match
    if (msaSequence === pdbSequence) return true;

    // Allow for small differences (e.g., missing terminal residues)
    // Check if one sequence is contained in the other (with some tolerance)
    const minLen = Math.min(msaSequence.length, pdbSequence.length);
    const maxLen = Math.max(msaSequence.length, pdbSequence.length);

    // If lengths are very different (>10%), don't match
    if (maxLen > 0 && (maxLen - minLen) / maxLen > 0.1) {
        return false;
    }

    // Check if the shorter sequence is contained in the longer one
    if (msaSequence.length <= pdbSequence.length) {
        return pdbSequence.includes(msaSequence);
    } else {
        return msaSequence.includes(pdbSequence);
    }
}

/**
 * Store MSA data in object structure
 * Consolidates all MSA storage logic into a single function
 * @param {Object} object - Object to store MSA data in
 * @param {Object} chainToMSA - Map of chainId -> {msaData}
 * @param {Object} msaToChains - Map of querySequence -> [chainId, ...]
 * @returns {Object} - The msaObj structure that was created/updated
 */
function storeMSADataInObject(object, chainToMSA, msaToChains, pairedMSAs = []) {
    if (!object || ((!chainToMSA || Object.keys(chainToMSA).length === 0) && pairedMSAs.length === 0)) {
        return null;
    }
    chainToMSA = chainToMSA || {};

    // Initialize MSA structure if it doesn't exist
    if (!object.msa) {
        object.msa = {
            msasBySequence: {}, // querySequence -> {msaData, chains}
            chainToSequence: {}, // chainId -> querySequence
            availableChains: [],
            defaultChain: null,
            msaToChains: {} // querySequence -> [chainId, ...]
        };
    }

    const msaObj = object.msa;

    // Store msaToChains mapping
    msaObj.msaToChains = msaToChains;

    // Store unique MSAs and map chains
    for (const [chainId, { msaData }] of Object.entries(chainToMSA)) {
        const querySeq = msaData.querySequence.toUpperCase();

        // Store MSA by sequence (only one per unique sequence)
        // msaData is stored directly - it remains the canonical unfiltered source
        // (We no longer mutate it, so no deep copy needed)
        if (!msaObj.msasBySequence[querySeq]) {
            msaObj.msasBySequence[querySeq] = {
                msaData,
                chains: msaToChains[querySeq] || []
            };
        }

        // Map chain to sequence
        msaObj.chainToSequence[chainId] = querySeq;

        // Add to available chains
        if (!msaObj.availableChains.includes(chainId)) {
            msaObj.availableChains.push(chainId);
        }
    }

    // THE PAIRED ALIGNMENT IS A SECOND ENTRY OVER THE SAME CHAINS, and it is
    // filed under its own query - the concatenation - so it can sit beside the
    // per-chain ones rather than displacing them. `chainToSequence` is the map
    // a chain is looked up through and holds ONE answer, so it points here only
    // for chains that have nothing else; the picker offers both either way,
    // because the picker is keyed by the alignment and not by the chain.
    for (const { msaData, chainBlocks } of pairedMSAs) {
        const querySeq = msaData.querySequence.toUpperCase();
        const chains = chainBlocks.map(b => b.chain);
        if (!msaObj.msasBySequence[querySeq]) {
            msaObj.msasBySequence[querySeq] = { msaData, chains, paired: true };
        }
        msaObj.msaToChains[querySeq] = chains;
        for (const chainId of chains) {
            if (!msaObj.chainToSequence[chainId]) msaObj.chainToSequence[chainId] = querySeq;
            if (!msaObj.availableChains.includes(chainId)) msaObj.availableChains.push(chainId);
        }
        // AND IT IS WHAT THE PANEL OPENS ON. `defaultChain` cannot say this -
        // it names a CHAIN, and a chain with its own alignment resolves to that
        // one through `chainToSequence`, so the paired view would sit in the
        // picker unopened while the thing it was built for went unseen.
        if (!msaObj.defaultQuery) msaObj.defaultQuery = querySeq;
    }

    // Set default chain (first available)
    if (msaObj.availableChains.length > 0 && !msaObj.defaultChain) {
        msaObj.defaultChain = msaObj.availableChains[0];
    }

    return msaObj;
}

/**
 * Load MSA data into the MSA viewer and recompute properties
 * This is a pure function that does NOT mutate stored MSA data.
 * The stored msaEntry.msaData remains the canonical unfiltered source.
 * The viewer maintains its own filtered copy internally.
 * 
 * @param {Object} msaData - MSA data object to load (unfiltered source data)
 * @param {string} chainId - Chain ID to associate with this MSA
 * @param {string} objectName - Name of the object containing this MSA
 * @param {Object} options - Optional configuration
 * @param {boolean} options.updateChainSelector - Whether to update chain selector (default: true)
 */
function loadMSADataIntoViewer(msaData, chainId, objectName, options = {}) {
    if (!window.MSA || !msaData) return;

    const {
        updateChainSelector = true
    } = options;

    // Load MSA data into viewer
    // NOTE: We do NOT mutate stored msaEntry.msaData - it remains the canonical unfiltered source
    // The viewer maintains its own filtered copy internally
    window.MSA.setMSAData(msaData, chainId);

    // Get filtered MSA data and recompute properties based on current filtering
    const filteredMSAData = window.MSA.getMSAData();
    if (filteredMSAData) {
        // Clear existing properties to force recomputation on filtered data
        filteredMSAData.frequencies = null;
        filteredMSAData.entropy = null;
        filteredMSAData.logOdds = null;
        // Compute properties
        MSA.computeMSAProperties(filteredMSAData);
    }

    // Update chain selector
    if (updateChainSelector && window.updateMSAChainSelectorIndex) {
        window.updateMSAChainSelectorIndex();
    }

    // Update sequence count to reflect the loaded MSA
    if (window.updateMSASequenceCount) {
        window.updateMSASequenceCount();
    }
    showMSACanvasContainers();

    // Apply filters to all MSAs (will update entropy for all chains)
    // This is deferred until needed - only computes entropy for other MSAs if they exist
    if (objectName && filteredMSAData) {
        const { coverageCutoff, identityCutoff } = getCurrentMSAFilters();
        applyFiltersToAllMSAs(objectName, {
            coverageCutoff,
            identityCutoff,
            activeChainId: chainId,
            activeFilteredMSAData: filteredMSAData
        });
    }

    // Ensure entropy colors stay in sync when new MSA data is loaded
    refreshEntropyColors();
}

/**
 * Compute and store frequencies and logOdds in MSA data
 * These properties are computed once and stored with the MSA for performance
 * @param {Object} msaData - MSA data object
 * @param {Array<boolean>} selectionMask - Optional mask indicating which positions to include (for dim mode)
 */


/**
 * Merge multiple MSAs that match the same chain
 * @param {Array} msaDataList - Array of {msaData, filename} objects
 * @returns {Object} - Merged MSA data object
 */
function mergeMSAs(msaDataList) {
    if (!msaDataList || msaDataList.length === 0) return null;
    if (msaDataList.length === 1) {
        // Compute properties for single MSA
        MSA.computeMSAProperties(msaDataList[0].msaData);
        return msaDataList[0].msaData;
    }

    // Use first MSA as base (preserve query sequence and metadata)
    const baseMSA = msaDataList[0].msaData;
    const mergedMSA = {
        querySequence: baseMSA.querySequence,
        queryLength: baseMSA.queryLength,
        sequences: [...baseMSA.sequences], // Start with first MSA's sequences
        filenames: msaDataList.map(m => m.filename || '').filter(f => f)
    };

    // Track unique sequences (by sequence string, case-insensitive, ignoring gaps)
    const sequenceSet = new Set();
    // Add base sequences
    for (const seq of mergedMSA.sequences) {
        const seqKey = (seq.sequence || '').replace(/-/g, '').toUpperCase();
        if (seqKey) {
            sequenceSet.add(seqKey);
        }
    }

    // Merge sequences from other MSAs
    for (let i = 1; i < msaDataList.length; i++) {
        const { msaData } = msaDataList[i];
        if (!msaData || !msaData.sequences) continue;

        for (const seq of msaData.sequences) {
            const seqKey = (seq.sequence || '').replace(/-/g, '').toUpperCase();
            if (seqKey && !sequenceSet.has(seqKey)) {
                sequenceSet.add(seqKey);
                mergedMSA.sequences.push(seq);
            }
        }
    }

    // Compute properties for merged MSA
    MSA.computeMSAProperties(mergedMSA);

    return mergedMSA;
}

/**
 * Match MSAs to chains by comparing query sequences
 * Merges multiple MSAs that match the same chain
 * @param {Array} msaDataList - Array of {msaData, filename} objects
 * @param {Object} chainSequences - Map of chainId -> sequence string
 * @returns {Object} - Map of chainId -> {msaData} for matched chains, and msaToChains mapping
 */
function matchMSAsToChains(msaDataList, chainSequences) {
    // First, collect all MSAs per chain (before merging)
    const chainToMSAList = {}; // chainId -> [{msaData, filename}, ...]
    const msaToChains = {}; // querySequence -> [chainId, ...]
    const pairedMSAs = []; // [{msaData, filename, chainBlocks}, ...]

    // The AF3 server's own layout first: four files that are ONE alignment
    // between them. They are still matched per chain below, so the picker
    // offers each chain's own view as well as the paired one.
    const af3 = af3ServerPairedMSA(msaDataList, chainSequences);
    if (af3) pairedMSAs.push(af3);

    for (const { msaData, filename } of msaDataList) {
        if (!msaData || !msaData.querySequence) continue;

        const msaQuerySequence = msaData.querySequence.toUpperCase();

        // Find all chains that match this MSA's query sequence
        const matchedChains = [];
        for (const [chainId, chainSequence] of Object.entries(chainSequences)) {
            if (sequencesMatch(msaQuerySequence, chainSequence)) {
                // Collect MSAs per chain (multiple MSAs can match same chain)
                if (!chainToMSAList[chainId]) {
                    chainToMSAList[chainId] = [];
                }
                chainToMSAList[chainId].push({ msaData, filename });
                matchedChains.push(chainId);
            }
        }

        // A QUERY THAT MATCHES NO CHAIN MAY MATCH ALL OF THEM AT ONCE. Asked
        // only per chain, a paired alignment is silently dropped - it is too
        // long for every chain by more than the tolerance allows. It is NOT
        // merged with per-chain alignments and never enters chainToMSAList:
        // they are different widths, and a paired MSA is a second way of
        // looking at the same chains rather than more rows for one of them.
        if (matchedChains.length === 0) {
            const chainBlocks = splitQueryIntoChainBlocks(msaData.querySequence, chainSequences);
            if (chainBlocks) {
                msaData.chainBlocks = chainBlocks;
                if (window.MSA?.annotateChainBlocks) window.MSA.annotateChainBlocks(msaData);
                // 🔴 THE CHAINS' OWN ALIGNMENTS COME OUT OF IT FIRST. A single
                // concatenated file is the ONLY thing this object has, so
                // showing the paired rows alone would put the rest of the depth
                // nowhere - and it is most of it: a complex search returns a
                // few hundred paired rows over thousands of unpaired ones. Each
                // block becomes an ordinary per-chain alignment, which is where
                // that depth goes and what the conservation is measured on.
                if (window.MSA?.splitByChainBlocks) {
                    for (const part of window.MSA.splitByChainBlocks(msaData)) {
                        if (!chainToMSAList[part.chain]) chainToMSAList[part.chain] = [];
                        chainToMSAList[part.chain].push({
                            msaData: part.msaData, filename: `${filename}:${part.chain}`
                        });
                    }
                }
                const paired = window.MSA?.pairedRowsOnly
                    ? window.MSA.pairedRowsOnly(msaData) : msaData;
                MSA.computeMSAProperties(paired);
                pairedMSAs.push({ msaData: paired, filename, chainBlocks });
            }
            continue;
        }

        // Store which chains this MSA maps to (before merging)
        if (matchedChains.length > 0) {
            if (!msaToChains[msaQuerySequence]) {
                msaToChains[msaQuerySequence] = [];
            }
            // Add chains that aren't already in the list
            for (const chainId of matchedChains) {
                if (!msaToChains[msaQuerySequence].includes(chainId)) {
                    msaToChains[msaQuerySequence].push(chainId);
                }
            }
        }
    }

    // Now merge MSAs for each chain that has multiple MSAs
    const chainToMSA = {}; // chainId -> {msaData}
    for (const [chainId, msaList] of Object.entries(chainToMSAList)) {
        if (msaList.length > 1) {
            // Multiple MSAs for this chain - merge them
            const mergedMSA = mergeMSAs(msaList);
            if (mergedMSA) {
                chainToMSA[chainId] = { msaData: mergedMSA };
            }
        } else if (msaList.length === 1) {
            // Single MSA for this chain - compute properties
            MSA.computeMSAProperties(msaList[0].msaData);
            chainToMSA[chainId] = { msaData: msaList[0].msaData };
        }
    }

    // Update msaToChains to reflect merged MSAs
    // Group chains by their merged MSA query sequence
    const mergedMsaToChains = {};
    for (const [chainId, { msaData }] of Object.entries(chainToMSA)) {
        const querySeq = msaData.querySequence.toUpperCase(); // Query sequence has no gaps
        if (!mergedMsaToChains[querySeq]) {
            mergedMsaToChains[querySeq] = [];
        }
        if (!mergedMsaToChains[querySeq].includes(chainId)) {
            mergedMsaToChains[querySeq].push(chainId);
        }
    }

    return { chainToMSA, msaToChains: mergedMsaToChains, pairedMSAs };
}


// ============================================================================
// PDBe API MAPPINGS (UniProt to PDB)
// ============================================================================

/**
 * Fetch UniProt to PDB mappings from PDBe API
 * @param {string} pdbId - 4-character PDB ID
 * @returns {Promise<Object>} - Mapping structure: {struct_asym_id: {uniprot_id: str, pdb_to_uniprot: {pdb_resnum: uniprot_resnum}, uniprot_to_pdb: {uniprot_resnum: pdb_resnum}}}
 *                              Uses struct_asym_id (mmCIF chain ID) not chain_id (author chain ID)
 */
async function fetchPDBeMappings(pdbId) {
    const pdbCode = pdbId.toLowerCase();
    const apiUrl = `https://www.ebi.ac.uk/pdbe/api/mappings/uniprot/${pdbCode}/`;

    try {
        const response = await fetch(apiUrl);
        if (!response.ok) {
            if (response.status === 404) {
                throw new Error(`PDBe mappings not found for PDB ID ${pdbCode.toUpperCase()}`);
            }
            throw new Error(`Failed to fetch PDBe mappings (HTTP ${response.status})`);
        }

        const data = await response.json();

        // Parse the response structure
        // Format: {"1ubq": {"UniProt": {"P0CG48": {"mappings": [...]}}}}
        const pdbEntry = data[pdbCode];
        if (!pdbEntry || !pdbEntry.UniProt) {
            return {};
        }

        // Check if UniProt object is empty (no mappings available)
        const uniprotEntries = Object.entries(pdbEntry.UniProt);
        if (uniprotEntries.length === 0) {
            return {}; // Empty UniProt object, return empty mappings
        }

        const mappings = {};

        // Iterate over each UniProt entry
        for (const [uniprotId, uniprotData] of uniprotEntries) {
            if (!uniprotData.mappings || !Array.isArray(uniprotData.mappings)) {
                continue;
            }

            // Process each mapping range
            for (const mapping of uniprotData.mappings) {
                // Use struct_asym_id for mmCIF chain identifiers (not chain_id which is author chain ID)
                const chainId = mapping.struct_asym_id;
                if (!chainId) continue;

                // Initialize mapping for this chain if not exists
                // If chain already exists from a different UniProt ID, skip (use first one)
                if (!mappings[chainId]) {
                    mappings[chainId] = {
                        uniprot_id: uniprotId,
                        pdb_to_uniprot: {},
                        uniprot_to_pdb: {}
                    };
                } else if (mappings[chainId].uniprot_id !== uniprotId) {
                    // Chain already mapped to a different UniProt ID, skip this mapping
                    console.warn(`Chain ${chainId} already mapped to ${mappings[chainId].uniprot_id}, skipping ${uniprotId}`);
                    continue;
                }

                // Build residue-to-residue mappings from the range
                // Use residue_number (internal PDB numbering) for mapping
                const pdbStart = mapping.start.residue_number;
                const pdbEnd = mapping.end.residue_number;
                const unpStart = mapping.unp_start;
                const unpEnd = mapping.unp_end;

                // Validate the range (check for null/undefined, not truthiness, to handle negative numbers)
                if (pdbStart == null || pdbEnd == null || unpStart == null || unpEnd == null) {
                    console.warn(`Invalid mapping range for chain ${chainId}:`, mapping);
                    continue;
                }

                // Calculate the length of the mapped region
                const pdbRangeLength = pdbEnd - pdbStart + 1;
                const unpRangeLength = unpEnd - unpStart + 1;

                // The ranges should have the same length (1-to-1 mapping)
                // But handle cases where they might differ slightly
                const rangeLength = Math.min(pdbRangeLength, unpRangeLength);

                // Create mappings for each residue in the range
                for (let i = 0; i < rangeLength; i++) {
                    const pdbResnum = pdbStart + i;
                    const unpResnum = unpStart + i;

                    // Only add if not already mapped (in case of overlapping ranges)
                    // Prefer earlier mappings if there are conflicts
                    // Use String() to ensure consistent key type (handles negative numbers correctly)
                    const pdbKey = String(pdbResnum);
                    if (!mappings[chainId].pdb_to_uniprot[pdbKey]) {
                        mappings[chainId].pdb_to_uniprot[pdbKey] = unpResnum;
                    }
                    if (!mappings[chainId].uniprot_to_pdb[unpResnum]) {
                        mappings[chainId].uniprot_to_pdb[unpResnum] = pdbResnum;
                    }
                }
            }
        }

        return mappings;
    } catch (e) {
        console.error(`Error fetching PDBe mappings for ${pdbCode.toUpperCase()}:`, e);
        throw e;
    }
}

// ============================================================================
// MSA TRIMMING AND ALIGNMENT
// ============================================================================

/**
 * Trim and align MSA to match PDB sequence using SIFTS mappings
 * Handles PDB insertions (positions not in UniProt) by adding gap columns
 * Mutates the first sequence to exactly match the PDB sequence
 * @param {Object} msaData - MSA data object from parseA3M()
 * @param {string} pdbSequence - PDB chain sequence (no gaps)
 * @param {Object} siftsMapping - SIFTS mapping for this chain: {uniprot_id, pdb_to_uniprot, uniprot_to_pdb}
 * @param {Array<number>} pdbResidueNumbers - Array of PDB residue numbers corresponding to each position in pdbSequence
 * @returns {Object} - Trimmed MSA data compatible with parseA3M format
 */
function trimMSAToPDB(msaData, pdbSequence, siftsMapping, pdbResidueNumbers = null) {
    if (!msaData || !msaData.querySequence || !pdbSequence) {
        return msaData; // Return original if invalid input
    }

    // Get UniProt sequence from MSA (query sequence has no gaps)
    const uniprotSequence = msaData.querySequence.toUpperCase();
    const pdbSeqUpper = pdbSequence.toUpperCase();

    // If sequences already match (after removing gaps), no trimming needed
    if (uniprotSequence === pdbSeqUpper) {
        return msaData;
    }

    // Build mapping: PDB sequence position (0-indexed) -> MSA column index
    const pdbToMsaCol = {};

    // If we have SIFTS residue mappings, use them for precise alignment
    if (siftsMapping && siftsMapping.pdb_to_uniprot && Object.keys(siftsMapping.pdb_to_uniprot).length > 0) {
        // Map PDB sequence positions to UniProt positions, then to MSA columns
        // First, build UniProt position -> MSA column mapping
        // Query sequence has no gaps, so mapping is one-to-one
        const uniprotToMsaCol = {};

        for (let msaCol = 0; msaCol < msaData.querySequence.length; msaCol++) {
            const uniprotPos = msaCol + 1; // 1-indexed UniProt position
            uniprotToMsaCol[uniprotPos] = msaCol;
        }

        // Now map PDB sequence positions to MSA columns via UniProt
        // Use pdbResidueNumbers if available, otherwise assume sequential numbering starting from 1
        if (pdbResidueNumbers && pdbResidueNumbers.length === pdbSequence.length) {
            // We have actual PDB residue numbers for each sequence position
            for (let seqIdx = 0; seqIdx < pdbSequence.length; seqIdx++) {
                const pdbResnum = pdbResidueNumbers[seqIdx];
                // Treat missing/non-numeric PDB numbers as "no mapping" (PDB insertion)
                if (pdbResnum == null || (typeof pdbResnum === 'number' && !Number.isFinite(pdbResnum))) {
                    continue; // Will be treated as insertion (gap column)
                }
                // Convert to string for lookup (handles negative numbers correctly)
                const pdbKey = String(pdbResnum);
                const uniprotResnum = siftsMapping.pdb_to_uniprot[pdbKey];
                if (uniprotResnum !== undefined) {
                    const msaCol = uniprotToMsaCol[uniprotResnum];
                    if (msaCol !== undefined) {
                        pdbToMsaCol[seqIdx] = msaCol;
                    }
                }
                // If pdbResnum is not in mapping, it will be treated as an insertion (gap column)
            }
        } else {
            // Fallback: assume PDB residue numbers are sequential starting from 1
            for (const [pdbResnumStr, uniprotResnum] of Object.entries(siftsMapping.pdb_to_uniprot)) {
                const pdbResnum = parseInt(pdbResnumStr);
                if (!isNaN(pdbResnum)) {
                    const pdbIdx = pdbResnum - 1; // Convert to 0-indexed
                    if (pdbIdx >= 0 && pdbIdx < pdbSequence.length) {
                        const msaCol = uniprotToMsaCol[uniprotResnum];
                        if (msaCol !== undefined) {
                            pdbToMsaCol[pdbIdx] = msaCol;
                        }
                    }
                }
            }
        }
    } else {
        // Fallback: simple alignment by matching sequences
        // Try to find where PDB sequence aligns with UniProt sequence
        const pdbInUniprot = uniprotSequence.indexOf(pdbSeqUpper);
        const uniprotInPdb = pdbSeqUpper.indexOf(uniprotSequence);

        let msaStartOffset = 0;
        let pdbStartOffset = 0;

        if (pdbInUniprot >= 0) {
            // PDB sequence is contained in UniProt sequence
            msaStartOffset = pdbInUniprot;
            pdbStartOffset = 0;
        } else if (uniprotInPdb >= 0) {
            // UniProt sequence is contained in PDB sequence
            msaStartOffset = 0;
            pdbStartOffset = uniprotInPdb;
        } else {
            // Try to align from the start, allowing for small mismatches
            msaStartOffset = 0;
            pdbStartOffset = 0;
        }

        // Build mapping for positions that exist in both
        let msaPos = msaStartOffset;
        let pdbPos = pdbStartOffset;

        for (let msaCol = 0; msaCol < msaData.querySequence.length && pdbPos < pdbSequence.length; msaCol++) {
            if (msaData.querySequence[msaCol] !== '-') {
                if (msaPos < uniprotSequence.length && pdbPos < pdbSeqUpper.length) {
                    // Match if characters are the same
                    if (uniprotSequence[msaPos] === pdbSeqUpper[pdbPos]) {
                        pdbToMsaCol[pdbPos] = msaCol;
                        pdbPos++;
                    } else if (Math.abs(msaPos - msaStartOffset - (pdbPos - pdbStartOffset)) < 5) {
                        // Allow small offset differences (up to 5 positions)
                        pdbToMsaCol[pdbPos] = msaCol;
                        pdbPos++;
                    }
                }
                msaPos++;
            }
        }
    }

    // Build trimmed MSA: iterate through PDB positions in order
    // For each PDB position:
    //   - If mapped to MSA: use that MSA column
    //   - If not mapped (PDB insertion): add gap column
    const trimmedSequences = [];
    const trimmedQuerySequence = [];

    // Build trimmed sequences column by column, matching PDB sequence exactly
    for (let pdbIdx = 0; pdbIdx < pdbSequence.length; pdbIdx++) {
        const msaCol = pdbToMsaCol[pdbIdx];

        if (msaCol !== undefined && msaCol < msaData.querySequence.length) {
            // This PDB position maps to an MSA column
            // Use the MSA character, but mutate query sequence to match PDB if different
            const msaChar = msaData.querySequence[msaCol];
            // For query sequence, always use PDB character to ensure exact match
            trimmedQuerySequence.push(pdbSequence[pdbIdx]);

            // For other sequences, use MSA character (or gap if it's a gap in MSA)
            for (let seqIdx = 0; seqIdx < msaData.sequences.length; seqIdx++) {
                if (!trimmedSequences[seqIdx]) {
                    trimmedSequences[seqIdx] = {
                        ...msaData.sequences[seqIdx],
                        sequence: []
                    };
                }
                const seqChar = (msaCol < msaData.sequences[seqIdx].sequence.length)
                    ? msaData.sequences[seqIdx].sequence[msaCol]
                    : '-';
                trimmedSequences[seqIdx].sequence.push(seqChar);
            }
        } else {
            // This PDB position is an insertion (not in UniProt/MSA)
            // Add gap column for all MSA sequences, but use PDB character for query sequence
            trimmedQuerySequence.push(pdbSequence[pdbIdx]);

            // Add gaps for all other sequences
            for (let seqIdx = 0; seqIdx < msaData.sequences.length; seqIdx++) {
                if (!trimmedSequences[seqIdx]) {
                    trimmedSequences[seqIdx] = {
                        ...msaData.sequences[seqIdx],
                        sequence: []
                    };
                }
                trimmedSequences[seqIdx].sequence.push('-');
            }
        }
    }

    // Convert sequence arrays to strings
    const trimmedSequencesFinal = trimmedSequences.map(seq => ({
        ...seq,
        sequence: seq.sequence.join('')
    }));

    // Ensure the query sequence is included in the sequences array
    // The query sequence should match the trimmed query sequence exactly
    const trimmedQuerySeqStr = trimmedQuerySequence.join('');
    const queryIndex = msaData.queryIndex !== undefined ? msaData.queryIndex : 0;

    // Update the query sequence in the sequences array to match the trimmed version
    // The query sequence entry should be updated to use the trimmed query sequence
    if (trimmedSequencesFinal.length > 0) {
        if (queryIndex >= 0 && queryIndex < trimmedSequencesFinal.length) {
            // Update the existing query sequence entry at its original index
            trimmedSequencesFinal[queryIndex].sequence = trimmedQuerySeqStr;
        } else {
            // If queryIndex is out of bounds, add query sequence at the beginning
            trimmedSequencesFinal.unshift({
                name: trimmedSequencesFinal[0]?.name?.toLowerCase().includes('query')
                    ? trimmedSequencesFinal[0].name
                    : 'query',
                sequence: trimmedQuerySeqStr,
                identity: 1.0,
                coverage: 1.0
            });
        }
    } else {
        // If no sequences, add the query sequence as the only sequence
        trimmedSequencesFinal.push({
            name: 'query',
            sequence: trimmedQuerySeqStr,
            identity: 1.0,
            coverage: 1.0
        });
    }

    // Recalculate identity and coverage for all sequences after trimming
    const trimmedQueryLength = trimmedQuerySeqStr.length;
    for (const seq of trimmedSequencesFinal) {
        if (seq.name.toLowerCase().includes('query')) {
            seq.identity = 1.0;
            seq.coverage = 1.0;
        } else {
            // Calculate identity (fraction of matching residues to query)
            let matches = 0;
            let total = 0;
            for (let i = 0; i < seq.sequence.length && i < trimmedQuerySeqStr.length; i++) {
                const c1 = seq.sequence[i].toUpperCase();
                const c2 = trimmedQuerySeqStr[i].toUpperCase();
                if (c1 !== '-' && c1 !== 'X' && c2 !== '-' && c2 !== 'X') {
                    total++;
                    if (c1 === c2) matches++;
                }
            }
            seq.identity = total > 0 ? matches / total : 0;

            // Calculate coverage (non-gap positions / query length)
            let nonGapCount = 0;
            for (let i = 0; i < seq.sequence.length; i++) {
                if (seq.sequence[i] !== '-' && seq.sequence[i] !== 'X') {
                    nonGapCount++;
                }
            }
            seq.coverage = trimmedQueryLength > 0 ? nonGapCount / trimmedQueryLength : 0;
        }
    }

    // Create trimmed MSA data object
    // Query sequence now exactly matches PDB sequence
    const trimmedMSA = {
        querySequence: trimmedQuerySeqStr,
        queryLength: trimmedQuerySeqStr.length,
        sequences: trimmedSequencesFinal,
        queryIndex: queryIndex >= 0 && queryIndex < trimmedSequencesFinal.length ? queryIndex : 0
    };

    return trimmedMSA;
}


/**
 * Apply current structure selection to MSA viewer
 * Maps structure positions to MSA positions and highlights them in the MSA viewer
 */
/**
 * THE MSA IS VIEW-ONLY, AND THIS IS WHAT MAKES IT SO.
 *
 * It used to dim to the structure's selection: pick a residue and every column
 * of the alignment but that one greyed out. A hundred and fifty lines to do it,
 * because the mapping is not simple - a paired alignment has one global column
 * axis, so chain B's residue 3 is column `blockB.start + 3`, and the sets are
 * filed per chain holding global columns. All of that existed to change some
 * pixels' opacity.
 *
 * IT IS NOT WHAT AN ALIGNMENT IS FOR. The MSA answers "what does evolution say
 * about this protein" - depth, coverage, conservation, the block-diagonal
 * staircase of a paired search - and every one of those is a statement about
 * the WHOLE alignment. Dimming most of it to whatever residue was last clicked
 * takes the picture away at the moment you are reading it, and the reader had
 * no way to say no: any click anywhere, on the canvas or the strip, redimmed it.
 *
 * WHAT IS NOT AFFECTED IS THE SELECTION ITSELF. It still marks the structure,
 * still fills the selection panel, and is still what Copy, Cut and Delete act
 * on - which is why every call site of this stays where it is: after a Cut the
 * object's residues have renumbered and the MSA has to be told, and being told
 * "nothing is dimmed" is the correct thing to tell it.
 *
 * `null` is the value that means NO DIMMING - not an empty set, which
 * buildSelectionMask reads as "dim everything" (it was Hide All's answer).
 */
function applySelectionToMSA() {
    if (!viewerApi?.renderer || !window.MSA) return;
    const objectName = viewerApi.renderer.currentObjectName;
    if (!objectName) return;
    const obj = viewerApi.renderer.objectsData[objectName];
    if (!obj || !obj.msa) return;

    obj.msa.selectedPositions = null;
    if (window.MSA.updateMSAViewSelectionState) {
        window.MSA.updateMSAViewSelectionState();
    }
}

