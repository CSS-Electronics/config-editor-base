import React from "react";
import { connect } from "react-redux";
import Files from "react-files";
import * as actionsEditor from "../editorBase/actions";
import Ajv from "ajv";
import { parseCanFrameCsv } from "./canFrameCsvParser";
import CollapsiblePreview from "./CollapsiblePreview";
import { parseDbcFiles, findDbcMatch, extractPgn } from "./dbcParser";
import { evaluateFilters, defaultRouterBaseChannel } from "./filterEvaluator";
import SimpleDropdown from "./SimpleDropdown";
import { revisionAtLeast } from "../editorBase/utils";
import { aggregateFramesById, isStaticId, STATIC_MAX_CHANGES_PCT } from "./staticMessages";

// Default filter configurations
import canedgeDefaultFilters from "./filterBuilder/canedge-default-filters-01.09.json";
import canedgeDefaultFiltersGps0109 from "./filterBuilder/canedge-default-filters-gps-01.09.json";
import canedgeDefaultFiltersGps0110 from "./filterBuilder/canedge-default-filters-gps-01.10.json";
import canmodRouterDefaultFilters from "./filterBuilder/canmod-router-default-filters-01.02.json";

import merge from "deepmerge";

// Prescaler options
const prescalerOptions = [
  { value: "none", label: "None" },
  { value: "count", label: "Count" },
  { value: "time", label: "Time" },
  { value: "data", label: "Data" },
  { value: "simple", label: "Simple" }
];

// Filter limits per channel - CANedge
const MAX_11BIT_FILTERS_CANEDGE = 128;
const MAX_29BIT_FILTERS_CANEDGE = 64;

// Filter limits per channel - CANmod.router (32 total per channel, regardless of bit type)
const MAX_FILTERS_CANMOD_ROUTER = 32;

// Valid CAN channels for CANedge
const CANEDGE_CHANNELS = ["CAN1", "CAN2", "CAN9"];

// Minimum config revision for merge/reset/summary (newer revisions are supported automatically)
const MIN_FIRMWARE_CANEDGE = "01.08";
const MIN_FIRMWARE_CANMOD_ROUTER = "01.02";

// Minimum CANedge config revision for the SIMPLE prescaler (prescaler_type 4)
const MIN_FIRMWARE_SIMPLE_PRESCALER = "01.10";

// Largest CSV the Filter builder loads (parsed fully in memory)
const MAX_CSV_SIZE_MB = 100;

class FilterBuilderTool extends React.Component {
  constructor(props) {
    super(props);

    this.handleCsvUpload = this.handleCsvUpload.bind(this);
    this.handleDbcUpload = this.handleDbcUpload.bind(this);
    this.parseCsvFile = this.parseCsvFile.bind(this);
    this.handleSearchChange = this.handleSearchChange.bind(this);
    this.handleEntryToggle = this.handleEntryToggle.bind(this);
    this.selectTop = this.selectTop.bind(this);
    this.selectMatched = this.selectMatched.bind(this);
    this.handleMasterToggle = this.handleMasterToggle.bind(this);
    this.mergeData = this.mergeData.bind(this);
    this.generateFilterConfig = this.generateFilterConfig.bind(this);
    this.testMergedFile = this.testMergedFile.bind(this);
    this.onMerge = this.onMerge.bind(this);
    this.onDownload = this.onDownload.bind(this);
    this.onReset = this.onReset.bind(this);
    this.onSubmit = this.onSubmit.bind(this);
    this.onValidationError = this.onValidationError.bind(this);

    this.state = {
      csvFileName: "",
      dbcFileNames: [],
      csvData: null,
      filteredCsvData: null,
      dbcData: null,
      mergedEntries: [],
      searchQuery: "",
      groupJ1939Pgns: false,
      showFilteredSummary: false,
      filterReductionPercent: 0,
      isLoading: false,
      // Filter builder state
      filterType: "acceptance", // "acceptance" or "rejection"
      prescalerType: "simple",
      prescalerValue: 1,
      dataPrescalerMask: "",
      filterMergeMode: "replace", // "replace" or "append"
      generatedFilterConfig: {},
      mergedConfig: {},
      mergedConfigValid: "Unknown",
      showFilterPreview: false,
      // CANmod.router channel mapping (CSV channel numbers for S1-S4): CAN11-14 for tunnel ID 0x10, CAN15-18 for 0x12
      ...FilterBuilderTool.routerChannelState(props.formData)
    };

    this.csvFileReader = new FileReader();
    this.csvFileReader.onload = (event) => {
      this.parseCsvFile(event.target.result);
    };
    this.csvFileReader.onerror = (event) => {
      this.props.showAlert("danger", "Failed to read CSV file: " + (event.target.error?.message || "Unknown error"));
      this.setState({ isLoading: false });
    };

    this.pendingDbcFiles = [];
    this.dbcFilesLoaded = 0;
    this.rawFrames = []; // Store raw frames for filter evaluation
  }

  /**
   * Default S1-S4 channel mapping state for a config (by its tunnel ID, see filterEvaluator.defaultRouterBaseChannel)
   */
  static routerChannelState(formData) {
    const base = defaultRouterBaseChannel(formData);
    return {
      channelMapS1: String(base),
      channelMapS2: String(base + 1),
      channelMapS3: String(base + 2),
      channelMapS4: String(base + 3)
    };
  }

  /**
   * S1-S4 mapping for the filter evaluator: {can_s1: 11, ...} (the same channels the filter builder uses)
   */
  getRouterChannels() {
    const { channelMapS1, channelMapS2, channelMapS3, channelMapS4 } = this.state;
    return {
      can_s1: parseInt(channelMapS1, 10),
      can_s2: parseInt(channelMapS2, 10),
      can_s3: parseInt(channelMapS3, 10),
      can_s4: parseInt(channelMapS4, 10)
    };
  }

  /**
   * Check if the loaded config is a CANmod.router
   * Uses detectedDeviceType from Redux state (set by actions.js)
   */
  isCanmodRouter() {
    return this.props.detectedDeviceType === "CANmod.router";
  }

  /**
   * Get valid channels for current device type based on channel mapping
   */
  getValidChannels() {
    if (this.props.deviceType === "CANmod") {
      if (!this.isCanmodRouter()) {
        return [];
      }
      const { channelMapS1, channelMapS2, channelMapS3, channelMapS4 } = this.state;
      return [`CAN${channelMapS1}`, `CAN${channelMapS2}`, `CAN${channelMapS3}`, `CAN${channelMapS4}`];
    }
    return CANEDGE_CHANNELS;
  }

  /**
   * Get the channel mapping for CANmod.router based on user-defined channel numbers
   */
  getChannelMapping() {
    const { channelMapS1, channelMapS2, channelMapS3, channelMapS4 } = this.state;
    return {
      [`CAN${channelMapS1}`]: "can_s1",
      [`CAN${channelMapS2}`]: "can_s2",
      [`CAN${channelMapS3}`]: "can_s3",
      [`CAN${channelMapS4}`]: "can_s4"
    };
  }

  /**
   * Check if a channel is valid for the current device configuration
   */
  isChannelValid(channel) {
    const validChannels = this.getValidChannels();
    return validChannels.includes(channel);
  }

  /**
   * Get firmware version from config filename
   */
  getConfigVersion() {
    const { editorConfigFiles } = this.props;
    if (editorConfigFiles && editorConfigFiles.length > 0) {
      const configFileName = editorConfigFiles[0].name;
      // Extract version like "01.09" from "config-01.09.json"
      const match = configFileName.match(/(\d{2}\.\d{2})/);
      return match ? match[1] : null;
    }
    return null;
  }

  /**
   * SIMPLE prescaler requires CANedge FW 01.10+ (allowed when no config is loaded)
   */
  isSimplePrescalerSupported() {
    if (this.props.deviceType === "CANmod") return false;
    const version = this.getConfigVersion();
    return !version || revisionAtLeast(version, MIN_FIRMWARE_SIMPLE_PRESCALER);
  }

  /**
   * Effective prescaler: SIMPLE is the default, but falls back to None for configs below 01.10
   */
  getPrescalerType() {
    const { prescalerType } = this.state;
    return prescalerType === "simple" && !this.isSimplePrescalerSupported() ? "none" : prescalerType;
  }

  componentDidUpdate(prevProps) {
    // the effective prescaler depends on the loaded config revision
    if (prevProps.editorConfigFiles !== this.props.editorConfigFiles && this.state.mergedEntries.some((e) => e.selected)) {
      this.generateFilterConfig();
    }
  }

  /**
   * Check if the config revision is at/above the minimum supported revision
   */
  isFirmwareVersionSupported() {
    const version = this.getConfigVersion();
    if (!version) return false;

    if (this.props.deviceType === "CANmod") {
      return revisionAtLeast(version, MIN_FIRMWARE_CANMOD_ROUTER);
    }
    return revisionAtLeast(version, MIN_FIRMWARE_CANEDGE);
  }

  /**
   * Calculate frame weight based on data payload length
   * Based on real MF4 size measurements:
   * - 8 bytes: 1.0 MB/min (baseline, weight = 4)
   * - 12 bytes: 1.75 MB/min (+75%, weight = 7)
   * - 16 bytes: 2.12 MB/min (+112%, weight = 8.48)
   * - 64 bytes: 4.16 MB/min (+316%, weight = 16.64)
   * Uses piecewise linear interpolation between anchor points.
   */
  calculateFrameWeight(dataLength) {
    // Anchor points based on MF4 measurements (relative to 8 bytes = 1.0)
    // 8B -> 1.0, 12B -> 1.75, 16B -> 2.12, 64B -> 4.16
    const baseWeight = 4; // Scale factor to keep weights in similar range

    if (dataLength <= 8) {
      return baseWeight * 1.0;
    } else if (dataLength <= 12) {
      // Interpolate between 8 (1.0) and 12 (1.75)
      const ratio = 1.0 + (dataLength - 8) * (1.75 - 1.0) / (12 - 8);
      return baseWeight * ratio;
    } else if (dataLength <= 16) {
      // Interpolate between 12 (1.75) and 16 (2.12)
      const ratio = 1.75 + (dataLength - 12) * (2.12 - 1.75) / (16 - 12);
      return baseWeight * ratio;
    } else {
      // Interpolate between 16 (2.12) and 64 (4.16)
      const ratio = 2.12 + (dataLength - 16) * (4.16 - 2.12) / (64 - 16);
      return baseWeight * ratio;
    }
  }

  parseCsvFile(csvContent) {
    try {
      this.setState({ isLoading: true });

      const result = parseCanFrameCsv(csvContent);

      if (result.error) {
        this.props.showAlert("danger", result.error);
        this.setState({ isLoading: false });
        return;
      }

      const frames = result.frames;

      if (frames.length === 0) {
        this.props.showAlert("warning", "No frames found in CSV file");
        this.setState({ isLoading: false });
        return;
      }

      // Store raw frames for filter evaluation
      this.rawFrames = frames;

      // Calculate time delta for rate calculations
      const firstTimestamp = frames[0].timestamp;
      const lastTimestamp = frames[frames.length - 1].timestamp;
      const timeDeltaSeconds = lastTimestamp - firstTimestamp;

      // Unique channel & ID combinations with weighted size and payload changes (static tag), by size
      const { entries, totalWeight } = aggregateFramesById(frames, (len) => this.calculateFrameWeight(len));

      // Calculate summary statistics
      const uniqueEntries = entries.length;
      const framesPerSecond = timeDeltaSeconds > 0 ? frames.length / timeDeltaSeconds : 0;
      // MB/min based on actual CSV file size
      const csvFileSizeBytes = this.csvFileSize || 0;
      const mbPerMin = timeDeltaSeconds > 0 ? (csvFileSizeBytes / (1024 * 1024)) / (timeDeltaSeconds / 60) : 0;
      // Calculate average data length for MF4/CSV ratio estimation
      const totalDataLength = frames.reduce((sum, f) => sum + (f.dataLength || 0), 0);
      const avgDataLength = frames.length > 0 ? totalDataLength / frames.length : 8;

      // Calculate IDs per channel
      const channelStats = new Map();
      for (const entry of entries) {
        if (!channelStats.has(entry.channel)) {
          channelStats.set(entry.channel, { total: 0, is29Bit: 0 });
        }
        const stats = channelStats.get(entry.channel);
        stats.total += 1;
        if (entry.idInt > 0x7FF) {
          stats.is29Bit += 1;
        }
      }

      const csvData = {
        entries,
        totalFrames: frames.length,
        totalWeight,
        uniqueEntries,
        framesPerSecond,
        mbPerMin,
        timeDeltaSeconds,
        channelStats,
        avgDataLength
      };

      this.setState({ csvData, isLoading: false }, () => {
        this.mergeData();
      });

      this.props.showAlert("success", `Loaded ${frames.length} frames`);
    } catch (e) {
      this.props.showAlert("danger", "Error parsing CSV file: " + e.message);
      this.setState({ isLoading: false });
    }
  }

  handleCsvUpload(file) {
    try {
      if (file && file.length > 0) {
        if (file[0].size > MAX_CSV_SIZE_MB * 1024 * 1024) {
          this.props.showAlert("warning", `CSV file exceeds ${MAX_CSV_SIZE_MB} MB limit`);
          return;
        }
        // Clear previous CSV data before loading new file
        this.rawFrames = [];
        this.csvFileSize = file[0].size;
        this.setState({
          csvFileName: file[0].name,
          showFilteredSummary: false,
          csvData: null,
          filteredCsvData: null,
          filterReductionPercent: 0,
          mergedEntries: []
        });
        this.csvFileReader.readAsText(file[0]);
      }
    } catch (e) {
      this.props.showAlert("danger", "Failed to load CSV file: " + e.message);
      this.setState({ isLoading: false });
    }
  }

  /**
   * Evaluate CSV data with current filter settings from Configuration File
   */
  evaluateWithFilters() {
    if (!this.rawFrames || this.rawFrames.length === 0) {
      this.props.showAlert("warning", "No CSV data loaded");
      return null;
    }

    // Get current configuration from props
    const configData = this.props.formData;
    if (!configData) {
      this.props.showAlert("warning", "No configuration file loaded");
      return null;
    }

    try {
      const { filteredFrames, stats, reductionPercent } = evaluateFilters(this.rawFrames, configData, this.props.detectedDeviceType,
        this.isCanmodRouter() ? this.getRouterChannels() : undefined);

      if (filteredFrames.length === 0) {
        // All frames filtered out
        return {
          csvData: {
            entries: [],
            totalFrames: 0,
            totalWeight: 0,
            uniqueEntries: 0,
            framesPerSecond: 0,
            mbPerMin: 0,
            timeDeltaSeconds: this.state.csvData?.timeDeltaSeconds || 0,
            channelStats: new Map()
          },
          reductionPercent
        };
      }

      // Calculate time delta for rate calculations
      const firstTimestamp = filteredFrames[0].timestamp;
      const lastTimestamp = filteredFrames[filteredFrames.length - 1].timestamp;
      const timeDeltaSeconds = lastTimestamp - firstTimestamp;

      // Unique channel & ID combinations with weighted size and payload changes (static tag), by size
      const { entries, totalWeight } = aggregateFramesById(filteredFrames, (len) => this.calculateFrameWeight(len));

      // Calculate summary statistics
      const uniqueEntries = entries.length;
      const framesPerSecond = timeDeltaSeconds > 0 ? filteredFrames.length / timeDeltaSeconds : 0;
      // Size reduction is byte-weighted (frame data length), not frame-count based, so prescaling
      // long CAN FD frames vs short frames is reflected correctly
      const originalWeight = this.state.csvData && this.state.csvData.totalWeight;
      const sizeReductionPercent = originalWeight > 0 ? (1 - totalWeight / originalWeight) * 100 : reductionPercent;
      const filteredFileSize = this.csvFileSize * (1 - sizeReductionPercent / 100);
      const originalTimeDelta = (this.state.csvData && this.state.csvData.timeDeltaSeconds) || timeDeltaSeconds;
      const mbPerMin = originalTimeDelta > 0 ? (filteredFileSize / (1024 * 1024)) / (originalTimeDelta / 60) : 0;
      // Calculate average data length for MF4/CSV ratio estimation
      const totalDataLength = filteredFrames.reduce((sum, f) => sum + (f.dataLength || 0), 0);
      const avgDataLength = filteredFrames.length > 0 ? totalDataLength / filteredFrames.length : 8;

      // Calculate IDs per channel
      const channelStats = new Map();
      for (const entry of entries) {
        if (!channelStats.has(entry.channel)) {
          channelStats.set(entry.channel, { total: 0, is29Bit: 0 });
        }
        const channelStat = channelStats.get(entry.channel);
        channelStat.total += 1;
        if (entry.idInt > 0x7FF) {
          channelStat.is29Bit += 1;
        }
      }

      return {
        csvData: {
          entries,
          totalFrames: filteredFrames.length,
          totalWeight,
          uniqueEntries,
          framesPerSecond,
          mbPerMin,
          timeDeltaSeconds,
          channelStats,
          avgDataLength
        },
        reductionPercent: sizeReductionPercent,
        filteredFileSize
      };
    } catch (e) {
      this.props.showAlert("danger", "Error evaluating filters: " + e.message);
      return null;
    }
  }

  /**
   * Toggle filtered summary view
   */
  toggleFilteredSummary() {
    const { showFilteredSummary, csvData } = this.state;

    if (!csvData) {
      this.props.showAlert("warning", "Please load a CSV file first");
      return;
    }

    if (!showFilteredSummary) {
      // Turning on - evaluate with current filters
      const result = this.evaluateWithFilters();
      if (result) {
        this.setState({
          showFilteredSummary: true,
          filteredCsvData: result.csvData,
          filterReductionPercent: result.reductionPercent
        }, () => {
          this.mergeData();
        });
      }
    } else {
      // Turning off - revert to original data
      this.setState({
        showFilteredSummary: false,
        filteredCsvData: null,
        filterReductionPercent: 0
      }, () => {
        this.mergeData();
      });
    }
  }

  handleDbcUpload(files) {
    try {
      if (!files || files.length === 0) return;

      this.pendingDbcFiles = [];
      this.dbcFilesLoaded = 0;
      this.dbcFilesErrored = 0;
      const fileNames = files.map(f => f.name);

      this.setState({ dbcFileNames: fileNames, isLoading: true });

      // Read all DBC files
      for (const file of files) {
        const reader = new FileReader();
        reader.onload = (event) => {
          this.pendingDbcFiles.push({
            name: file.name,
            content: event.target.result
          });
          this.dbcFilesLoaded++;

          if (this.dbcFilesLoaded + this.dbcFilesErrored === files.length) {
            this.processDbcFiles();
          }
        };
        reader.onerror = (event) => {
          this.dbcFilesErrored++;
          this.props.showAlert("warning", `Failed to read DBC file '${file.name}': ${event.target.error?.message || "Unknown error"}`);

          if (this.dbcFilesLoaded + this.dbcFilesErrored === files.length) {
            if (this.pendingDbcFiles.length > 0) {
              this.processDbcFiles();
            } else {
              this.setState({ isLoading: false });
            }
          }
        };
        reader.readAsText(file);
      }
    } catch (e) {
      this.props.showAlert("danger", "Failed to load DBC file(s): " + e.message);
      this.setState({ isLoading: false });
    }
  }

  processDbcFiles() {
    try {
      const dbcData = parseDbcFiles(this.pendingDbcFiles);

      // Show warning for files without valid prefix
      if (dbcData.hasWarnings) {
        const fileList = dbcData.filesWithoutPrefix.join(', ');
        this.props.showAlert(
          "warning",
          `No valid CAN channel prefix found for: ${fileList}. Specify the relevant channel via e.g. "can1-", "can2-" prefixes in the DBC file names.`
        );
      }

      const validFileNames = dbcData.parsedFiles
        .filter(f => f.hasValidPrefix)
        .map(f => f.filename);

      this.setState({ dbcData, dbcFileNames: validFileNames, isLoading: false }, () => {
        this.mergeData();
      });

      const validFiles = validFileNames.length;
      if (validFiles === 0) {
        this.props.showAlert(
          "warning",
          `Loaded 0 DBC file(s) with valid prefix - add a prefix such as 'can1-' or 'can2-' in order to use the DBC`
        );
      } else {
        this.props.showAlert("success", `Loaded ${validFiles} DBC file(s) with valid prefix`);
      }
    } catch (e) {
      this.props.showAlert("danger", "Error parsing DBC files: " + e.message);
      this.setState({ isLoading: false });
    }
  }

  mergeData() {
    const { csvData, filteredCsvData, dbcData, groupJ1939Pgns, showFilteredSummary } = this.state;

    // Use filtered data if showing filtered summary, otherwise use original
    const activeCsvData = showFilteredSummary && filteredCsvData ? filteredCsvData : csvData;

    if (!activeCsvData && !dbcData) {
      this.setState({ mergedEntries: [] });
      return;
    }

    let entries = activeCsvData ? activeCsvData.entries.map(entry => ({ ...entry })) : [];
    const dbcMessages = dbcData ? dbcData.allMessages : new Map();
    const channelJ1939Map = dbcData ? dbcData.channelJ1939Map : new Map();

    // Match CSV entries with DBC messages
    for (const entry of entries) {
      const match = findDbcMatch(entry.channel, entry.id, dbcMessages, channelJ1939Map);
      if (match) {
        entry.messageName = match.name;
        entry.messageComment = match.comment;
        entry.signals = match.signals;
        entry.isJ1939 = match.isJ1939;
        entry.matchedDbcKey = `${match.channel}_${match.idHex}`;
        entry.dbcLength = match.length;
        entry.lengthMismatch = entry.dataLength !== undefined && match.length !== undefined && entry.dataLength !== match.length;
      } else {
        entry.messageName = '';
        entry.messageComment = '';
        entry.signals = [];
        entry.isJ1939 = false;
        entry.matchedDbcKey = null;
        entry.dbcLength = null;
        entry.lengthMismatch = false;
      }

      // Calculate PGN for 29-bit IDs
      if (entry.idInt > 0x7FF) {
        entry.pgn = extractPgn(entry.idInt);
      }

      // Build search string for filtering (include MATCH_TRUE/MATCH_FALSE for searching)
      entry.searchString = [
        entry.channel,
        entry.id,
        entry.messageName,
        entry.messageComment,
        ...(entry.signals || []),
        entry.messageName ? 'match_true' : 'match_false',
        entry.isStatic ? 'static' : ''
      ].join(' ').toLowerCase();
    }

    // Add DBC-only entries (not in CSV)
    if (dbcData) {
      const csvKeys = new Set(entries.map(e => e.matchedDbcKey).filter(Boolean));

      for (const [key, msg] of dbcMessages) {
        if (!csvKeys.has(key)) {
          // Check if any CSV entry matched this DBC entry via J1939
          const alreadyMatched = entries.some(e => e.matchedDbcKey === key);
          if (alreadyMatched) continue;

          entries.push({
            uniqueId: `dbc_${key}`,
            channel: msg.channel,
            id: msg.idHex,
            idInt: msg.id,
            count: 0,
            totalWeight: 0,
            percentage: null, // N/A
            dataLength: null,
            dbcLength: msg.length,
            lengthMismatch: false,
            messageName: msg.name,
            messageComment: msg.comment,
            signals: msg.signals,
            isJ1939: msg.isJ1939,
            selected: false,
            fromDbcOnly: true,
            searchString: [
              msg.channel,
              msg.idHex,
              msg.name,
              msg.comment,
              ...(msg.signals || []),
              'no_data' // DBC-only entries have no data in CSV
            ].join(' ').toLowerCase()
          });
        }
      }
    }

    // Group all 29-bit IDs by J1939 PGN if enabled
    if (groupJ1939Pgns) {
      const pgnGroups = new Map();
      const non29BitEntries = [];

      for (const entry of entries) {
        // Check if this is a 29-bit ID (regardless of DBC J1939 flag)
        const is29Bit = entry.idInt > 0x7FF;

        if (is29Bit) {
          // Calculate PGN if not already set
          const pgn = entry.pgn !== undefined ? entry.pgn : extractPgn(entry.idInt);
          const groupKey = `${entry.channel}_PGN${pgn.toString(16).toUpperCase()}`;

          if (!pgnGroups.has(groupKey)) {
            pgnGroups.set(groupKey, {
              ...entry,
              pgn,
              groupedIds: [entry.id],
              groupedCount: entry.count || 0,
              groupedChanges: entry.changes || 0,
              groupedPercentage: entry.percentage || 0,
              isGroup: true
            });
          } else {
            const group = pgnGroups.get(groupKey);
            group.groupedIds.push(entry.id);
            group.groupedCount += entry.count || 0;
            group.groupedChanges += entry.changes || 0;
            group.groupedPercentage += entry.percentage || 0;
          }
        } else {
          non29BitEntries.push(entry);
        }
      }

      // A PGN group is static if its IDs together are (changes counted per ID, then summed)
      for (const group of pgnGroups.values()) {
        group.isStatic = isStaticId(group.idInt, group.groupedChanges, group.groupedCount);
        group.searchString = group.searchString.replace(/ static$/, '') + (group.isStatic ? ' static' : '');
      }

      entries = [...Array.from(pgnGroups.values()), ...non29BitEntries];
      entries.sort((a, b) => (b.groupedPercentage || b.percentage || 0) - (a.groupedPercentage || a.percentage || 0));
    }

    this.setState({ mergedEntries: entries });
  }

  handleSearchChange(e) {
    this.setState({ searchQuery: e.target.value });
  }

  handleEntryToggle(uniqueId) {
    this.setState(prevState => {
      const mergedEntries = prevState.mergedEntries.map(entry =>
        entry.uniqueId === uniqueId ? { ...entry, selected: !entry.selected } : entry
      );
      return { mergedEntries };
    }, () => {
      // Regenerate filter config if any entries are selected
      if (this.state.mergedEntries.some(e => e.selected)) {
        this.generateFilterConfig();
      } else {
        this.setState({ generatedFilterConfig: {}, mergedConfig: {}, mergedConfigValid: "Unknown" });
      }
    });
  }

  selectTop(count) {
    const filteredEntries = this.getFilteredEntries();
    // Get top N entries by percentage, excluding NO_DATA entries (fromDbcOnly)
    // Only select from entries with MATCH_TRUE or MATCH_FALSE
    // For CANmod, also exclude entries from invalid channels
    const dataEntries = filteredEntries.filter(e =>
      !e.fromDbcOnly &&
      (this.props.deviceType !== "CANmod" || this.isChannelValid(e.channel))
    );
    const topIds = new Set(dataEntries.slice(0, count).map(e => e.uniqueId));

    this.setState(prevState => {
      const mergedEntries = prevState.mergedEntries.map(entry =>
        ({ ...entry, selected: topIds.has(entry.uniqueId) })
      );
      return { mergedEntries };
    }, () => {
      if (this.state.mergedEntries.some(e => e.selected)) {
        this.generateFilterConfig();
      } else {
        this.setState({ generatedFilterConfig: {}, mergedConfig: {}, mergedConfigValid: "Unknown" });
      }
    });
  }

  // Matched = has messageName (MATCH_TRUE), Unmatched = no messageName (MATCH_FALSE)
  selectMatched(matched) {
    this.selectWhere(e => (matched ? e.messageName : !e.messageName));
  }

  // Select the filtered entries with data (not NO_DATA) that pass the predicate; for CANmod, only valid channels
  selectWhere(predicate) {
    const matchedIds = new Set(
      this.getFilteredEntries()
        .filter(e => !e.fromDbcOnly &&
          predicate(e) &&
          (this.props.deviceType !== "CANmod" || this.isChannelValid(e.channel)))
        .map(e => e.uniqueId)
    );

    this.setState(prevState => {
      const mergedEntries = prevState.mergedEntries.map(entry =>
        ({ ...entry, selected: matchedIds.has(entry.uniqueId) })
      );
      return { mergedEntries };
    }, () => {
      if (this.state.mergedEntries.some(e => e.selected)) {
        this.generateFilterConfig();
      } else {
        this.setState({ generatedFilterConfig: {}, mergedConfig: {}, mergedConfigValid: "Unknown" });
      }
    });
  }

  handleMasterToggle() {
    const filteredEntries = this.getFilteredEntries();
    // For CANmod, only consider entries from valid channels
    const selectableEntries = this.props.deviceType === "CANmod"
      ? filteredEntries.filter(e => this.isChannelValid(e.channel))
      : filteredEntries;
    const allSelected = selectableEntries.length > 0 && selectableEntries.every(e => e.selected);

    this.setState(prevState => {
      const selectableIds = new Set(selectableEntries.map(e => e.uniqueId));
      const mergedEntries = prevState.mergedEntries.map(entry =>
        selectableIds.has(entry.uniqueId) ? { ...entry, selected: !allSelected } : entry
      );
      return { mergedEntries };
    }, () => {
      // Regenerate filter config if any entries are selected
      if (this.state.mergedEntries.some(e => e.selected)) {
        this.generateFilterConfig();
      } else {
        this.setState({ generatedFilterConfig: {}, mergedConfig: {}, mergedConfigValid: "Unknown" });
      }
    });
  }

  getFilteredEntries() {
    const { mergedEntries, searchQuery } = this.state;
    if (!searchQuery.trim()) return mergedEntries;

    const query = searchQuery.toLowerCase();
    return mergedEntries.filter(entry => entry.searchString.includes(query));
  }

  /**
   * Generate filter configuration from selected entries
   */
  generateFilterConfig() {
    const { mergedEntries, groupJ1939Pgns, filterType, prescalerValue, dataPrescalerMask, csvData } = this.state;
    const prescalerType = this.getPrescalerType();

    // Get selected entries
    const selectedEntries = mergedEntries.filter(e => e.selected);
    if (selectedEntries.length === 0) {
      this.props.showAlert("warning", "Please select at least one entry to generate filters");
      return null;
    }

    // Group by channel
    const channelGroups = {};
    for (const entry of selectedEntries) {
      const channel = entry.channel; // e.g., "CAN1"
      if (!channelGroups[channel]) {
        channelGroups[channel] = [];
      }
      channelGroups[channel].push(entry);
    }

    const isCanmodRouter = this.props.deviceType === "CANmod" && this.isCanmodRouter();

    // Validate filter limits per channel
    for (const [channel, entries] of Object.entries(channelGroups)) {
      if (isCanmodRouter) {
        // CANmod.router: 32 total filters per channel (regardless of bit type)
        const totalFilters = entries.length;
        if (totalFilters > MAX_FILTERS_CANMOD_ROUTER) {
          this.props.showAlert("warning", `${channel}: Too many filters (${totalFilters}). Maximum is ${MAX_FILTERS_CANMOD_ROUTER} per channel.`);
          return null;
        }
        // Validate channel is valid for current channel mapping
        if (!this.isChannelValid(channel)) {
          const validChannels = this.getValidChannels().join(", ");
          this.props.showAlert("warning", `${channel} is not valid for this CANmod.router configuration. Valid channels: ${validChannels}`);
          return null;
        }
      } else {
        // CANedge: separate limits for 11-bit and 29-bit
        let count11Bit = 0;
        let count29Bit = 0;

        for (const entry of entries) {
          if (entry.isGroup && entry.groupedIds) {
            count29Bit += 1;
          } else if (entry.idInt > 0x7FF) {
            count29Bit += 1;
          } else {
            count11Bit += 1;
          }
        }

        if (count11Bit > MAX_11BIT_FILTERS_CANEDGE) {
          this.props.showAlert("warning", `${channel}: Too many 11-bit filters (${count11Bit}). Maximum is ${MAX_11BIT_FILTERS_CANEDGE}.`);
          return null;
        }
        if (count29Bit > MAX_29BIT_FILTERS_CANEDGE) {
          this.props.showAlert("warning", `${channel}: Too many 29-bit filters (${count29Bit}). Maximum is ${MAX_29BIT_FILTERS_CANEDGE}.`);
          return null;
        }
      }
    }

    // Build filter config
    const filterConfig = {};

    // Get channel mapping based on device type
    let channelToConfigKey;
    if (isCanmodRouter) {
      channelToConfigKey = this.getChannelMapping();
    } else {
      channelToConfigKey = {
        "CAN1": "can_1",
        "CAN2": "can_2",
        "CAN9": "can_internal"
      };
    }

    for (const [channel, entries] of Object.entries(channelGroups)) {
      const configKey = channelToConfigKey[channel];
      if (!configKey) continue;

      const filters = [];

      for (const entry of entries) {
        // Determine prescaler settings
        let prescaler_type = 0;
        let prescaler_value = undefined;

        // Determine filter type value (0 = acceptance, 1 = rejection)
        const filterTypeValue = filterType === "rejection" ? 1 : 0;

        if (prescalerType === "count") {
          prescaler_type = 1;
          prescaler_value = Math.min(Math.max(1, prescalerValue), 256);
        } else if (prescalerType === "time") {
          prescaler_type = 2;
          prescaler_value = Math.min(Math.max(1, prescalerValue), 4194304);
        } else if (prescalerType === "data") {
          prescaler_type = 3;
          prescaler_value = dataPrescalerMask || "";
        } else if (prescalerType === "simple") {
          prescaler_type = 4;
        }

        if (entry.isGroup && groupJ1939Pgns && entry.groupedIds) {
          // J1939 PGN group - use mask method
          const pgn = entry.pgn || extractPgn(entry.idInt);
          const isPdu1 = (pgn & 0xFF00) < 0xF000;

          // For mask method: f1 = filter ID, f2 = mask
          // PDU1: mask 3FF0000 (ignores destination + source)
          // PDU2: mask 3FFFF00 (ignores source only)
          const mask = isPdu1 ? "3FF0000" : "3FFFF00";
          const filterId = isPdu1
            ? ((pgn & 0x3FF00) << 8).toString(16).toUpperCase()
            : (pgn << 8).toString(16).toUpperCase();

          let filter;
          if (isCanmodRouter) {
            // CANmod.router: different filter structure with frame_format
            filter = {
              name: (entry.messageName || `PGN ${pgn.toString(16).toUpperCase()}`).substring(0, 16),
              state: 1,
              id_format: 1, // Extended (29-bit)
              frame_format: 2, // 2 = Both (CAN + CAN FD)
              f1: filterId,
              f2: mask,
              prescaler_type: prescaler_type
            };
          } else {
            // CANedge: uses type and method fields
            filter = {
              name: (entry.messageName || `PGN ${pgn.toString(16).toUpperCase()}`).substring(0, 16),
              state: 1,
              type: filterTypeValue,
              id_format: 1, // Extended (29-bit)
              method: 1, // Mask
              f1: filterId,
              f2: mask,
              prescaler_type: prescaler_type
            };
          }

          if (prescaler_value !== undefined) {
            filter.prescaler_value = prescaler_value;
          }

          filters.push(filter);
        } else if (isCanmodRouter) {
          // CANmod.router: use mask method only (no range support)
          // CANmod.router uses different filter structure: frame_format instead of method/type
          const isExtended = entry.idInt > 0x7FF;
          const idHex = parseInt(entry.id, 16).toString(16).toUpperCase(); // Normalize ID

          // Special case: DBC-only J1939 29-bit IDs should use PGN mask method
          const isDbcOnlyJ1939 = !csvData && entry.isJ1939 && isExtended;

          let filter;
          if (isDbcOnlyJ1939) {
            // Use PGN mask method for J1939 DBC-only entries
            const pgn = extractPgn(entry.idInt);
            const isPdu1 = (pgn & 0xFF00) < 0xF000;

            // For mask method: f1 = filter ID, f2 = mask
            // PDU1: mask 3FF0000 (ignores destination + source)
            // PDU2: mask 3FFFF00 (ignores source only)
            const mask = isPdu1 ? "3FF0000" : "3FFFF00";
            const filterId = isPdu1
              ? ((pgn & 0x3FF00) << 8).toString(16).toUpperCase()
              : (pgn << 8).toString(16).toUpperCase();

            filter = {
              name: (entry.messageName || `PGN ${pgn.toString(16).toUpperCase()}`).substring(0, 16),
              state: 1,
              id_format: 1, // Extended (29-bit)
              frame_format: 2, // 2 = Both (CAN + CAN FD)
              f1: filterId,
              f2: mask,
              prescaler_type: prescaler_type
            };
          } else {
            // For exact ID match: f1 = ID, f2 = 7FF (11-bit) or 1FFFFFFF (29-bit)
            filter = {
              name: (entry.messageName || idHex).substring(0, 16),
              state: 1,
              id_format: isExtended ? 1 : 0,
              frame_format: 2, // 2 = Both (CAN + CAN FD)
              f1: idHex,
              f2: isExtended ? "1FFFFFFF" : "7FF", // Full mask for exact match
              prescaler_type: prescaler_type
            };
          }

          if (prescaler_value !== undefined) {
            filter.prescaler_value = prescaler_value;
          }

          filters.push(filter);
        } else {
          // CANedge: Individual ID
          const isExtended = entry.idInt > 0x7FF;
          const idHex = entry.id.toUpperCase();

          // Special case: DBC-only J1939 29-bit IDs should use PGN mask method
          const isDbcOnlyJ1939 = !csvData && entry.isJ1939 && isExtended;

          let filter;
          if (isDbcOnlyJ1939) {
            // Use PGN mask method for J1939 DBC-only entries
            const pgn = extractPgn(entry.idInt);
            const isPdu1 = (pgn & 0xFF00) < 0xF000;

            // For mask method: f1 = filter ID, f2 = mask
            // PDU1: mask 3FF0000 (ignores destination + source)
            // PDU2: mask 3FFFF00 (ignores source only)
            const mask = isPdu1 ? "3FF0000" : "3FFFF00";
            const filterId = isPdu1
              ? ((pgn & 0x3FF00) << 8).toString(16).toUpperCase()
              : (pgn << 8).toString(16).toUpperCase();

            filter = {
              name: (entry.messageName || `PGN ${pgn.toString(16).toUpperCase()}`).substring(0, 16),
              state: 1,
              type: filterTypeValue,
              id_format: 1, // Extended (29-bit)
              method: 1, // Mask
              f1: filterId,
              f2: mask,
              prescaler_type: prescaler_type
            };
          } else {
            // Standard range method
            filter = {
              name: (entry.messageName || idHex).substring(0, 16),
              state: 1,
              type: filterTypeValue,
              id_format: isExtended ? 1 : 0,
              method: 0, // Range
              f1: idHex,
              f2: idHex,
              prescaler_type: prescaler_type
            };
          }

          if (prescaler_value !== undefined) {
            filter.prescaler_value = prescaler_value;
          }

          filters.push(filter);
        }
      }

      if (isCanmodRouter) {
        // CANmod.router: filter is a direct array under phy.can_sX.filter
        if (!filterConfig.phy) {
          filterConfig.phy = {};
        }
        filterConfig.phy[configKey] = {
          filter: filters
        };
      } else {
        // CANedge: filter.id is an array under can_X.filter.id
        filterConfig[configKey] = {
          filter: {
            id: filters
          }
        };
      }
    }

    this.setState({ generatedFilterConfig: filterConfig }, () => {
      this.testMergedFile();
    });

    return filterConfig;
  }

  /**
   * Test merged file for validation
   */
  testMergedFile() {
    const { generatedFilterConfig, filterMergeMode } = this.state;
    const { formData } = this.props;

    if (!formData || Object.keys(generatedFilterConfig).length === 0) {
      return;
    }

    let mergedConfigTemp;

    if (filterMergeMode === "replace") {
      // Replace: overwrite existing filters
      const overwriteMerge = (destinationArray, sourceArray, options) => sourceArray;
      mergedConfigTemp = merge(formData, generatedFilterConfig, {
        arrayMerge: overwriteMerge,
      });
    } else if (filterMergeMode === "append_top") {
      // Append top: new filters at the beginning
      const appendTopMerge = (destinationArray, sourceArray, options) => [...sourceArray, ...destinationArray];
      mergedConfigTemp = merge(formData, generatedFilterConfig, {
        arrayMerge: appendTopMerge,
      });
    } else {
      // Append bottom: new filters at the end
      const appendBottomMerge = (destinationArray, sourceArray, options) => [...destinationArray, ...sourceArray];
      mergedConfigTemp = merge(formData, generatedFilterConfig, {
        arrayMerge: appendBottomMerge,
      });
    }

    this.setState({ mergedConfig: mergedConfigTemp }, () => {
      // Validate merged config against schema using AJV directly
      const { schemaContent } = this.props;
      if (schemaContent && mergedConfigTemp) {
        try {
          const ajv = new Ajv({ allErrors: true, strict: false, logger: false });
          const validate = ajv.compile(schemaContent);
          const valid = validate(mergedConfigTemp);
          if (!valid && validate.errors) {
            console.log("AJV validation errors:", validate.errors);
          }
          this.setState({ mergedConfigValid: valid });
        } catch (e) {
          console.log("AJV compilation/validation exception:", e);
          this.setState({ mergedConfigValid: false });
        }
      }
    });
  }

  onSubmit() {
    this.setState({ mergedConfigValid: true });
  }

  onValidationError() {
    this.setState({ mergedConfigValid: false });
  }

  /**
   * Validate that combined filter counts (existing + new) don't exceed limits
   */
  validateCombinedFilterLimits() {
    const { generatedFilterConfig, filterMergeMode } = this.state;
    const { formData } = this.props;
    const isCanmodRouter = this.isCanmodRouter();

    if (!formData || Object.keys(generatedFilterConfig).length === 0) {
      return { valid: true };
    }

    // If replacing, we only need to check the new filters (already validated in generateFilterConfig)
    if (filterMergeMode === "replace") {
      return { valid: true };
    }

    const errors = [];

    if (isCanmodRouter) {
      // CANmod.router: filters are in phy.can_sX.filter (direct array)
      // 32 total filters per channel regardless of bit type
      const channelMapping = this.getChannelMapping();

      for (const [csvChannel, configKey] of Object.entries(channelMapping)) {
        // Count existing filters
        let existingCount = 0;
        if (formData.phy?.[configKey]?.filter && Array.isArray(formData.phy[configKey].filter)) {
          existingCount = formData.phy[configKey].filter.length;
        }

        // Count new filters
        let newCount = 0;
        if (generatedFilterConfig.phy?.[configKey]?.filter && Array.isArray(generatedFilterConfig.phy[configKey].filter)) {
          newCount = generatedFilterConfig.phy[configKey].filter.length;
        }

        const totalCount = existingCount + newCount;
        if (totalCount > MAX_FILTERS_CANMOD_ROUTER) {
          errors.push(`${csvChannel}: Combined filters (${existingCount} existing + ${newCount} new = ${totalCount}) exceeds limit of ${MAX_FILTERS_CANMOD_ROUTER}`);
        }
      }
    } else {
      // CANedge: filters are in can_X.filter.id
      const channelToConfigKey = {
        "CAN1": "can_1",
        "CAN2": "can_2",
        "CAN9": "can_internal"
      };

      for (const [channel, configKey] of Object.entries(channelToConfigKey)) {
        // Count existing filters in formData
        let existing11Bit = 0;
        let existing29Bit = 0;

        if (formData[configKey] && formData[configKey].filter && formData[configKey].filter.id) {
          for (const filter of formData[configKey].filter.id) {
            if (filter.id_format === 1) {
              existing29Bit++;
            } else {
              existing11Bit++;
            }
          }
        }

        // Count new filters in generatedFilterConfig
        let new11Bit = 0;
        let new29Bit = 0;

        if (generatedFilterConfig[configKey] && generatedFilterConfig[configKey].filter && generatedFilterConfig[configKey].filter.id) {
          for (const filter of generatedFilterConfig[configKey].filter.id) {
            if (filter.id_format === 1) {
              new29Bit++;
            } else {
              new11Bit++;
            }
          }
        }

        const total11Bit = existing11Bit + new11Bit;
        const total29Bit = existing29Bit + new29Bit;

        if (total11Bit > MAX_11BIT_FILTERS_CANEDGE) {
          errors.push(`${channel}: Combined 11-bit filters (${existing11Bit} existing + ${new11Bit} new = ${total11Bit}) exceeds limit of ${MAX_11BIT_FILTERS_CANEDGE}`);
        }
        if (total29Bit > MAX_29BIT_FILTERS_CANEDGE) {
          errors.push(`${channel}: Combined 29-bit filters (${existing29Bit} existing + ${new29Bit} new = ${total29Bit}) exceeds limit of ${MAX_29BIT_FILTERS_CANEDGE}`);
        }
      }
    }

    if (errors.length > 0) {
      return { valid: false, errors };
    }

    return { valid: true };
  }

  /**
   * Remove duplicate filter entries from arrays, keeping top entries and removing from bottom.
   * Two entries are duplicates if all fields match except 'name'.
   */
  removeDuplicateFilters(config) {
    let totalDuplicatesRemoved = 0;
    const isCanmodRouter = this.isCanmodRouter();

    if (isCanmodRouter) {
      // CANmod.router: filters are in phy.can_sX.filter (direct array)
      const channels = ["can_s1", "can_s2", "can_s3", "can_s4"];

      for (const channel of channels) {
        if (config.phy?.[channel]?.filter && Array.isArray(config.phy[channel].filter)) {
          const filters = config.phy[channel].filter;
          const seen = new Set();
          const uniqueFilters = [];

          for (const filter of filters) {
            const { name, ...fieldsWithoutName } = filter;
            const key = JSON.stringify(fieldsWithoutName);

            if (!seen.has(key)) {
              seen.add(key);
              uniqueFilters.push(filter);
            } else {
              totalDuplicatesRemoved++;
            }
          }

          config.phy[channel].filter = uniqueFilters;
        }
      }
    } else {
      // CANedge: filters are in can_X.filter.id
      const channels = ["can_1", "can_2", "can_internal"];

      for (const channel of channels) {
        if (config[channel] && config[channel].filter && config[channel].filter.id) {
          const filters = config[channel].filter.id;
          const seen = new Set();
          const uniqueFilters = [];

          for (const filter of filters) {
            const { name, ...fieldsWithoutName } = filter;
            const key = JSON.stringify(fieldsWithoutName);

            if (!seen.has(key)) {
              seen.add(key);
              uniqueFilters.push(filter);
            } else {
              totalDuplicatesRemoved++;
            }
          }

          config[channel].filter.id = uniqueFilters;
        }
      }
    }

    return { config, duplicatesRemoved: totalDuplicatesRemoved };
  }

  onMerge() {
    const { mergedConfig, mergedConfigValid } = this.state;

    // Check schema validation first
    if (mergedConfigValid !== true) {
      console.log("Merged config that failed validation:", mergedConfig);
      this.props.showAlert("warning", "Cannot merge - the combined configuration is invalid. Check console for details.");
      return;
    }

    // Validate combined filter limits before merge
    const validation = this.validateCombinedFilterLimits();
    if (!validation.valid) {
      this.props.showAlert("warning", validation.errors[0]);
      return;
    }

    // Remove duplicate filter entries
    const { config: dedupedConfig, duplicatesRemoved } = this.removeDuplicateFilters(JSON.parse(JSON.stringify(mergedConfig)));

    this.props.setConfigContent(dedupedConfig);
    this.props.setUpdatedFormData(dedupedConfig);

    if (duplicatesRemoved > 0) {
      this.props.showAlert("warning", `Merged filter configuration with Configuration File - ${duplicatesRemoved} duplicate entries removed`);
    } else {
      this.props.showAlert("success", "Merged filter configuration with Configuration File");
    }
  }

  onDownload() {
    const { generatedFilterConfig } = this.state;

    const dataStr = JSON.stringify(generatedFilterConfig, null, 2);
    const dataUri = 'data:application/json;charset=utf-8,' + encodeURIComponent(dataStr);

    const exportFileDefaultName = 'filter-config.json';

    const linkElement = document.createElement('a');
    linkElement.setAttribute('href', dataUri);
    linkElement.setAttribute('download', exportFileDefaultName);
    linkElement.click();
  }

  onReset() {
    const { formData, deviceType } = this.props;

    if (!formData || Object.keys(formData).length === 0) {
      this.props.showAlert("warning", "No configuration file loaded");
      return;
    }

    // Determine which default filter config to use
    let defaultFilters;
    const isCanmodRouter = this.isCanmodRouter();
    // Detect GNSS devices by checking if formData has a 'gnss' section
    const isGnssDevice = formData && formData.gnss !== undefined;

    if (deviceType === "CANmod" && isCanmodRouter) {
      defaultFilters = canmodRouterDefaultFilters;
    } else if (isGnssDevice) {
      defaultFilters = revisionAtLeast(this.getConfigVersion(), "01.10")
        ? canedgeDefaultFiltersGps0110
        : canedgeDefaultFiltersGps0109;
    } else {
      defaultFilters = canedgeDefaultFilters;
    }

    // Deep merge the default filters into the current config
    const overwriteMerge = (destinationArray, sourceArray, options) => sourceArray;
    const resetConfig = merge(formData, defaultFilters, {
      arrayMerge: overwriteMerge,
    });

    this.props.setConfigContent(resetConfig);
    this.props.setUpdatedFormData(resetConfig);
    this.props.showAlert("success", "CAN channel filters reset to defaults (record everything)");
  }

  renderBarChart(percentage, maxPercentage) {
    // Simple vanilla bar chart using div with background
    // Scale relative to maxPercentage so the highest bar fills the width
    const maxWidth = 25;
    const barWidth = Math.max(1, (percentage / maxPercentage) * maxWidth);

    return (
      <div
        style={{
          width: `${barWidth}px`,
          height: "10px",
          backgroundColor: "#46a5e0",
          borderRadius: "2px",
          display: "inline-block"
        }}
      />
    );
  }

  render() {
    const { csvFileName, dbcFileNames, csvData, mergedEntries, searchQuery, groupJ1939Pgns, isLoading } = this.state;

    const filteredEntries = this.getFilteredEntries();
    const allFilteredSelected = filteredEntries.length > 0 && filteredEntries.every(e => e.selected);

    // Calculate max percentage for bar scaling - consider both individual and grouped entries
    const allPercentages = filteredEntries
      .map(e => e.isGroup ? e.groupedPercentage : e.percentage)
      .filter(p => p !== null && p !== undefined);
    const maxPercentage = allPercentages.length > 0 ? Math.max(...allPercentages) : 100;

    return (
      <div>
        <h4>Filter builder</h4>

        {/* Warning for non-router CANmod devices */}
        {this.props.deviceType === "CANmod" && this.props.formData && Object.keys(this.props.formData).length > 0 && !this.isCanmodRouter() && (
          <div style={{ fontSize: "12px", color: "#d9534f", marginBottom: "10px" }}>
            Only supported for CANmod.router
          </div>
        )}

        {/* Evaluate log file section */}
        <div className="form-group pl0 field-string">
          <div style={{ display: "flex", gap: "10px", alignItems: "center", flexWrap: "wrap" }}>
            {/* CSV Upload */}
            <div className="file-dropzone">
              <Files
                onChange={this.handleCsvUpload}
                onError={(error) => this.props.showAlert("danger", error.message)}
                accepts={[".csv"]}
                multiple={false}
                maxFileSize={MAX_CSV_SIZE_MB * 1024 * 1024}
                minFileSize={0}
                clickable
              >
                <button className="btn btn-primary">Load CSV</button>
              </Files>
            </div>

            {/* DBC Upload */}
            <div className="file-dropzone">
              <Files
                onChange={this.handleDbcUpload}
                onError={(error) => this.props.showAlert("danger", error.message)}
                accepts={[".dbc"]}
                multiple={true}
                maxFileSize={100000000}
                minFileSize={0}
                clickable
              >
                <button className="btn btn-primary">Load DBC(s)</button>
              </Files>
            </div>

            {/* Reset filters button */}
            {(() => {
              const isFirmwareSupported = this.isFirmwareVersionSupported();
              const isCanmod = this.props.deviceType === "CANmod";
              const isCanmodRouter = isCanmod && this.isCanmodRouter();
              const isDeviceSupported = !isCanmod || isCanmodRouter;
              const hasConfig = this.props.formData && Object.keys(this.props.formData).length > 0;

              return (
                <button
                  className="btn"
                  onClick={this.onReset}
                  disabled={!hasConfig || !isFirmwareSupported || !isDeviceSupported}
                  style={{
                    backgroundColor: "#fff",
                    border: "1px solid #ccc",
                    color: "#333"
                  }}
                >
                  Reset filters
                </button>
              );
            })()}
          </div>
          <span className="field-description field-description-shift">
            {this.props.deviceType === "CANmod"
              ? "Load CSV: Load a log file recorded with CANedge + CANmod.router(s), demuxed via 'mdf2mdf' and converted to CSV via 'mdf2csv'. Load DBC(s): Add DBC files with channel prefix (e.g. can11-abc.dbc). Reset filters: Reset all CAN channel filters to defaults (record everything)."
              : "Load CSV: Load a CSV from 'mdf2csv' reflecting a realistic log session. Load DBC(s): Add DBC files with channel prefix (e.g. can1-abc.dbc). Reset filters: Reset all CAN channel filters to defaults (record everything)."
            }
          </span>

          {/* Loaded file names */}
          {(csvFileName || dbcFileNames.length > 0) && (
            <div style={{ fontSize: "11px", color: "#666", marginTop: "6px" }} title={[csvFileName, ...dbcFileNames].filter(Boolean).join(', ')}>
              {[csvFileName, ...dbcFileNames].filter(Boolean).join(', ').length > 40
                ? [csvFileName, ...dbcFileNames].filter(Boolean).join(', ').substring(0, 40) + '...'
                : [csvFileName, ...dbcFileNames].filter(Boolean).join(', ')}
            </div>
          )}
        </div>

        {/* J1939 PGN Grouping checkbox - only show when CSV is loaded */}
        {csvData && (
          <div className="form-group pl0 field-string" style={{ marginTop: "10px", marginBottom: "0px" }}>
            <label style={{ display: "flex", alignItems: "center", cursor: "pointer", fontSize: "12px" }}>
              <input
                type="checkbox"
                checked={groupJ1939Pgns}
                onChange={() => {
                  this.setState({ groupJ1939Pgns: !groupJ1939Pgns }, () => {
                    this.mergeData();
                  });
                }}
                style={{ marginRight: "6px" }}
              />
              Group 29-bit IDs as PGNs
            </label>
            <p className="field-description field-description-shift">
              In J1939/ISOBUS/NMEA protocol use cases it can be relevant to evaluate messages at the 18-bit PGN level instead of the 29-bit ID level.
            </p>
          </div>
        )}

        {/* Show filtered summary checkbox - only show when CSV is loaded, disabled if no config or unsupported firmware */}
        {csvData && (() => {
          const isEnabled = this.props.formData && this.isFirmwareVersionSupported();
          return (
            <div className="form-group pl0 field-string" style={{ marginTop: "6px", marginBottom: "0px" }}>
              <label
                style={{
                  display: "flex",
                  alignItems: "center",
                  cursor: isEnabled ? "pointer" : "not-allowed",
                  fontSize: "12px",
                  opacity: isEnabled ? 1 : 0.5
                }}
              >
                <input
                  type="checkbox"
                  checked={this.state.showFilteredSummary}
                  onChange={() => this.toggleFilteredSummary()}
                  disabled={!isEnabled}
                  style={{ marginRight: "6px" }}
                />
                Show summary with current filters
              </label>
              <p className="field-description field-description-shift">
                Click to evaluate the estimated impact of your current Configuration File filters/prescalers on the log file CSV.
              </p>
            </div>
          );
        })()}

        {/* Loading indicator */}
        {isLoading && (
          <div style={{ padding: "20px", textAlign: "center", color: "#666" }}>
            Analyzing files...
          </div>
        )}

        {/* Analysis results */}
        {(csvData || this.state.dbcData) && !isLoading && (
          <div>
            {/* Channel mapping for CANmod.router */}
            {this.props.deviceType === "CANmod" && this.isCanmodRouter() && (
              <div className="form-group pl0 field-string" style={{ marginTop: "15px", marginBottom: "10px" }}>
                <div style={{ marginBottom: "4px" }}>Channel mapping</div>
                <div
                  style={{ display: "flex", gap: "12px", alignItems: "center", flexWrap: "wrap" }}
                  title="Control how the demuxed CSV CAN channels map from/to the Configuration File CAN channels."
                >
                  {["S1", "S2", "S3", "S4"].map((label, idx) => (
                    <div key={label} style={{ display: "flex", alignItems: "center", gap: "4px" }}>
                      <span style={{ fontSize: "12px" }}>{label}:</span>
                      <input
                        type="text"
                        className="form-control encryption-input"
                        value={this.state[`channelMap${label}`]}
                        onChange={(e) => this.setState({ [`channelMap${label}`]: e.target.value })}
                        style={{ width: "36px", padding: "1px 4px", fontSize: "12px", height: "22px" }}
                      />
                    </div>
                  ))}
                </div>
                <span className="field-description field-description-shift">
                  Control how the demuxed CSV CAN channels map from/to the Configuration File CAN channels.
                </span>
              </div>
            )}

            {/* Summary statistics label */}
            <div className="form-group pl0 field-string" style={{ marginTop: "15px", marginBottom: "5px" }}>
              Summary statistics
              <span className="field-description field-description-shift">
                The summary shows the CAN channel & ID ranked by the top size contributors in your CSV file. Size contribution is based on their occurence and data length. You can select entries to add them to your Configuration File filters.
              </span>
            </div>

            {/* Search and master checkbox */}
            <div style={{ display: "flex", alignItems: "center", marginBottom: "10px" }}>
              <label className="checkbox-design" style={{ marginRight: "10px" }}>
                <input
                  type="checkbox"
                  checked={allFilteredSelected}
                  onChange={this.handleMasterToggle}
                />
                <span></span>
              </label>
              <input
                type="text"
                className="form-control encryption-input"
                placeholder="Search IDs, names, signals ..."
                value={searchQuery}
                onChange={this.handleSearchChange}
                style={{ flex: 1 }}
              />
            </div>

            {/* Results table */}
            <div
              className="browse-file-preview"
              style={{
                maxHeight: "250px",
                padding: "0"
              }}
            >
              {/* Header */}
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  padding: "5px 8px",
                  borderBottom: "2px solid #ddd",
                  backgroundColor: "#f5f5f5",
                  fontWeight: "bold",
                  fontSize: "12px",
                  position: "sticky",
                  top: 0,
                  minWidth: "fit-content",
                  zIndex: 1
                }}
              >
                <span style={{ width: "24px", flexShrink: 0 }}></span>
                <span style={{ width: "95px", flexShrink: 0 }}>ID</span>
                <span style={{ width: "58px", flexShrink: 0 }}>Name</span>
                <span style={{ width: "62px", flexShrink: 0, paddingRight: "8px" }}>Size %</span>
                <span style={{ width: "55px", flexShrink: 0, textAlign: "right" }}>Frames</span>
                <span style={{ width: "40px", flexShrink: 0, textAlign: "right", marginLeft: "8px" }}>Len</span>
                <span
                  style={{ width: "50px", flexShrink: 0, marginLeft: "8px" }}
                  title={`Fewer than ${STATIC_MAX_CHANGES_PCT}% of the frames carry a new payload: Candidates for the Simple prescaler. Search 'static' to list them`}
                >Static</span>
                <span style={{ width: "85px", flexShrink: 0, marginLeft: "8px" }}>Comment</span>
                <span style={{ width: "70px", flexShrink: 0, marginLeft: "8px" }}>Match</span>
                <span style={{ width: "255px", flexShrink: 0, marginLeft: "8px" }}>Signals</span>
              </div>

              {/* Entries */}
              {filteredEntries.map((entry) => {
                const isChannelValid = this.props.deviceType === "CANmod" ? this.isChannelValid(entry.channel) : true;
                return (
                  <div
                    key={entry.uniqueId}
                    onClick={() => isChannelValid && this.handleEntryToggle(entry.uniqueId)}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      padding: "0px 8px",
                      borderBottom: "1px solid #eee",
                      fontSize: "12px",
                      cursor: isChannelValid ? "pointer" : "not-allowed",
                      backgroundColor: entry.selected ? "#e8f4fc" : (entry.fromDbcOnly ? "#f9f9f9" : "#fff"),
                      minWidth: "fit-content",
                      opacity: isChannelValid ? 1 : 0.4
                    }}
                  >
                    {/* Checkbox */}
                    <span style={{ width: "24px", flexShrink: 0 }} onClick={(e) => e.stopPropagation()}>
                      <label className="checkbox-design">
                        <input
                          type="checkbox"
                          checked={entry.selected}
                          disabled={!isChannelValid}
                          onChange={() => isChannelValid && this.handleEntryToggle(entry.uniqueId)}
                        />
                        <span></span>
                      </label>
                    </span>

                    {/* Channel & ID */}
                    <span
                      className="binary-text-alt-2"
                      style={{
                        width: "95px",
                        flexShrink: 0,
                        fontFamily: "monospace",
                        fontSize: "11px",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap"
                      }}
                      title={`${entry.channel} ${parseInt(entry.id, 16).toString(16).toUpperCase()}${entry.isGroup ? ` (+${entry.groupedIds.length - 1} more)` : ''}`}
                    >
                      {entry.channel} {parseInt(entry.id, 16).toString(16).toUpperCase()}
                    </span>

                    {/* Message Name */}
                    <span
                      style={{
                        width: "58px",
                        flexShrink: 0,
                        fontSize: "11px",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap"
                      }}
                      title={entry.messageName || ''}
                    >
                      {entry.messageName || ''}
                    </span>

                    {/* Size % with bar */}
                    <span style={{ width: "62px", flexShrink: 0, display: "flex", alignItems: "center", paddingRight: "8px" }}>
                      {entry.percentage !== null || entry.isGroup ? (
                        <span style={{ display: "flex", alignItems: "center" }}>
                          {this.renderBarChart(entry.isGroup ? entry.groupedPercentage : entry.percentage, maxPercentage)}
                          <span style={{ marginLeft: "4px", fontFamily: "monospace", fontSize: "11px" }}>
                            {(entry.isGroup ? entry.groupedPercentage : entry.percentage).toFixed(1)}%
                          </span>
                        </span>
                      ) : (
                        <span style={{ color: "#999", fontSize: "11px" }}>N/A</span>
                      )}
                    </span>

                    {/* Frame count */}
                    <span style={{
                      width: "55px",
                      flexShrink: 0,
                      textAlign: "right",
                      color: "#666",
                      fontSize: "11px"
                    }}>
                      {(() => {
                        const count = entry.isGroup ? entry.groupedCount : entry.count;
                        if (count >= 1000) {
                          return (count / 1000).toFixed(count >= 10000 ? 0 : 1) + 'K';
                        }
                        return count;
                      })()}
                    </span>

                    {/* Length */}
                    <span style={{
                      width: "40px",
                      flexShrink: 0,
                      textAlign: "right",
                      marginLeft: "8px",
                      fontSize: "11px",
                      color: entry.lengthMismatch ? "#d9534f" : "#666"
                    }}>
                      {entry.lengthMismatch
                        ? `${entry.dataLength}/${entry.dbcLength}`
                        : (entry.dataLength !== null && entry.dataLength !== undefined
                          ? entry.dataLength
                          : (entry.dbcLength !== null && entry.dbcLength !== undefined
                            ? entry.dbcLength
                            : ''))}
                    </span>

                    {/* Static: < 5% of the frames carry a new payload (searchable as 'static') */}
                    <span
                      style={{
                        width: "50px",
                        flexShrink: 0,
                        marginLeft: "8px",
                        fontSize: "10px",
                        fontFamily: "monospace",
                        color: "#46a5e0"
                      }}
                      title={(() => {
                        const frames = entry.isGroup ? entry.groupedCount : entry.count;
                        const changes = entry.isGroup ? entry.groupedChanges : entry.changes;
                        return frames > 0 ? `${((100 * changes) / frames).toFixed(1)}% of the frames carry a new payload` : '';
                      })()}
                    >
                      {entry.isStatic ? "STATIC" : ""}
                    </span>

                    {/* Comment */}
                    <span
                      style={{
                        width: "85px",
                        flexShrink: 0,
                        marginLeft: "8px",
                        fontSize: "11px",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                        color: "#666"
                      }}
                      title={entry.messageComment || ''}
                    >
                      {entry.messageComment || ''}
                    </span>

                    {/* Match */}
                    <span
                      style={{
                        width: "70px",
                        flexShrink: 0,
                        marginLeft: "8px",
                        fontSize: "10px",
                        fontFamily: "monospace",
                        color: entry.fromDbcOnly ? "#f0ad4e" : (entry.messageName ? "#5cb85c" : "#999")
                      }}
                    >
                      {entry.fromDbcOnly ? "NO_DATA" : (entry.messageName ? "MATCH_TRUE" : "MATCH_FALSE")}
                    </span>

                    {/* Signals */}
                    <span
                      style={{
                        width: "255px",
                        flexShrink: 0,
                        marginLeft: "8px",
                        fontSize: "11px",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                        color: "#666"
                      }}
                      title={entry.signals ? entry.signals.join(', ') : ''}
                    >
                      {entry.signals ? entry.signals.join(', ') : ''}
                    </span>
                  </div>
                );
              })}

              {filteredEntries.length === 0 && (
                <div style={{ padding: "10px", textAlign: "center", color: "#999" }}>
                  No entries found
                </div>
              )}
            </div>

            {/* Select buttons */}
            <div style={{ fontSize: "12px", marginTop: "4px", marginBottom: "6px" }}>
              <span
                style={{ color: "#46a5e0", cursor: "pointer" }}
                onClick={() => this.selectTop(30)}
              >Top 30</span>
              <span style={{ color: "#666", margin: "0 4px" }}>|</span>
              <span
                style={{ color: "#46a5e0", cursor: "pointer" }}
                onClick={() => this.selectTop(50)}
              >Top 50</span>
              <span style={{ color: "#666", margin: "0 4px" }}>|</span>
              <span
                style={{ color: "#46a5e0", cursor: "pointer" }}
                onClick={() => this.selectMatched(true)}
              >Matched</span>
              <span style={{ color: "#666", margin: "0 4px" }}>|</span>
              <span
                style={{ color: "#46a5e0", cursor: "pointer" }}
                onClick={() => this.selectMatched(false)}
              >Unmatched</span>
              <span style={{ color: "#666", margin: "0 4px" }}>|</span>
              <span
                style={{ color: "#46a5e0", cursor: "pointer" }}
                onClick={() => this.selectWhere(e => e.isStatic)}
                title={`Select the IDs where fewer than ${STATIC_MAX_CHANGES_PCT}% of the frames carry a new payload: Candidates for the Simple prescaler`}
              >Static</span>
            </div>

            {/* Summary statistics */}
            {csvData && (() => {
              const activeCsvData = this.state.showFilteredSummary && this.state.filteredCsvData ? this.state.filteredCsvData : csvData;
              const isFiltered = this.state.showFilteredSummary && this.state.filteredCsvData;
              const originalFileSize = this.csvFileSize / (1024 * 1024);
              const filteredFileSize = isFiltered ? originalFileSize * (1 - this.state.filterReductionPercent / 100) : originalFileSize;

              return (
                <div style={{ fontSize: "12px", marginTop: "10px", color: "#666", lineHeight: "1.6" }}>
                  {/* Line 1: Data */}
                  <div>
                    <strong>Data:</strong> {filteredFileSize.toFixed(1)} MB | {activeCsvData.totalFrames >= 1000000 ? (activeCsvData.totalFrames / 1000000).toFixed(1) + 'M' : (activeCsvData.totalFrames >= 1000 ? (activeCsvData.totalFrames / 1000).toFixed(activeCsvData.totalFrames >= 10000 ? 0 : 1) + 'K' : activeCsvData.totalFrames)} frames | {(activeCsvData.timeDeltaSeconds / 60).toFixed(1)} min | {Math.round(activeCsvData.framesPerSecond)} FPS
                  </div>

                  {/* Line 2: IDs by channel */}
                  <div>
                    <strong>Data IDs:</strong> {activeCsvData.channelStats.size > 0 ? Array.from(activeCsvData.channelStats.entries())
                      .sort((a, b) => a[0].localeCompare(b[0]))
                      .map(([channel, stats]) => {
                        const pgnCount = groupJ1939Pgns && stats.is29Bit > 0
                          ? mergedEntries.filter(e => e.channel === channel && !e.fromDbcOnly).length
                          : null;
                        return `${channel}: ${stats.total}${pgnCount !== null && pgnCount !== stats.total ? ` (${pgnCount} PGNs)` : ''}`;
                      }).join(' | ') : 'None'}
                  </div>

                  {/* Line 3: MB/min - ratio depends on avg data length (0.33 for 8 bytes, 0.48 for 12+ bytes) */}
                  {(() => {
                    const avgLen = activeCsvData.avgDataLength || 8;
                    // Linear interpolation: 8 bytes -> 0.33, 12+ bytes -> 0.48
                    const mf4Ratio = avgLen <= 8 ? 0.33 : (avgLen >= 12 ? 0.48 : 0.33 + (avgLen - 8) * (0.48 - 0.33) / (12 - 8));
                    const mfcRatio = mf4Ratio * 0.5;
                    return (
                      <div>
                        <strong>MB/min:</strong> CSV: {activeCsvData.mbPerMin.toFixed(1)} | MF4: ~{(activeCsvData.mbPerMin * mf4Ratio).toFixed(1)} | MFC: ~{(activeCsvData.mbPerMin * mfcRatio).toFixed(1)}
                      </div>
                    );
                  })()}

                  {/* Filtered indicator - below stats */}
                  {isFiltered && (
                    <div style={{ color: "#5cb85c", marginTop: "4px" }}>
                      Showing filtered summary (estimated size reduction: <strong>{this.state.filterReductionPercent.toFixed(1)}%</strong>)
                    </div>
                  )}

                </div>
              );
            })()}

            {/* Add Filters Section - always visible when data loaded, grayed out when no selection */}
            {(() => {
              const hasSelection = mergedEntries.some(e => e.selected);
              return (
                <div style={{ marginTop: "15px", opacity: hasSelection ? 1 : 0.5, pointerEvents: hasSelection ? "auto" : "none" }}>
                  {/* Horizontal divider */}
                  <hr style={{ border: "none", borderTop: "1px solid #ddd", margin: "15px 0" }} />

                  <div className="form-group pl0 field-string">
                    Add filters
                    <span className="field-description field-description-shift">
                      Select channel &amp; ID entries and add them as filters to your Configuration File (channels with no selections are unaffected).
                    </span>
                  </div>

                  {/* Type and Prescaler dropdowns - same row */}
                  <div className="row">
                    <div
                      className="col-xs-6"
                      style={{ opacity: this.props.deviceType === "CANmod" ? 0.5 : 1, pointerEvents: this.props.deviceType === "CANmod" ? "none" : "auto" }}
                      title={this.props.deviceType === "CANmod" ? "CANmod only supports acceptance filters" : ""}
                    >
                      <SimpleDropdown
                        name="Type"
                        options={[
                          { value: "acceptance", label: "Acceptance" },
                          { value: "rejection", label: "Rejection" }
                        ]}
                        value={this.state.filterType}
                        onChange={(opt) => this.setState({ filterType: opt.value }, () => this.generateFilterConfig())}
                      />
                    </div>
                    {this.state.filterType === "acceptance" && (
                      <div className="col-xs-6">
                        <SimpleDropdown
                          name="Prescaler"
                          options={prescalerOptions
                            // CANmod.router has no Simple prescaler (CANedge FW 01.10.XX+ only)
                            .filter((opt) => opt.value !== "simple" || this.props.deviceType !== "CANmod")
                            .map((opt) =>
                              opt.value === "simple" && !this.isSimplePrescalerSupported()
                                ? { ...opt, label: `Simple (requires FW ${MIN_FIRMWARE_SIMPLE_PRESCALER}.XX+)`, isDisabled: true }
                                : opt
                            )}
                          value={this.getPrescalerType()}
                          onChange={(opt) => this.setState({ prescalerType: opt.value }, () => this.generateFilterConfig())}
                          comment={this.getPrescalerType() === "simple"
                            ? "Records on any data change, plus at least ~1 frame/s per ID while the message is present"
                            : undefined}
                        />
                      </div>
                    )}
                  </div>

                  {/* Prescaler value input - below dropdowns */}
                  {this.state.filterType === "acceptance" && this.getPrescalerType() !== "none" && this.getPrescalerType() !== "simple" && (
                    <div className="form-group pl0 field-string">
                      {this.getPrescalerType() === "count" && "Count value"}
                      {this.getPrescalerType() === "time" && "Time interval (ms)"}
                      {this.getPrescalerType() === "data" && "Data mask (hex)"}
                      {(this.getPrescalerType() === "count" || this.getPrescalerType() === "time") && (
                        <input
                          type="number"
                          className="form-control encryption-input"
                          min="1"
                          max={this.getPrescalerType() === "count" ? 256 : 4194304}
                          value={this.state.prescalerValue}
                          onChange={(e) => this.setState({ prescalerValue: parseInt(e.target.value) || 1 }, () => this.generateFilterConfig())}
                        />
                      )}
                      {this.getPrescalerType() === "data" && (
                        <input
                          type="text"
                          className="form-control encryption-input"
                          value={this.state.dataPrescalerMask}
                          onChange={(e) => {
                            const val = e.target.value.toUpperCase();
                            if (/^[a-fA-F0-9]*$/.test(val) && val.length <= 16) {
                              this.setState({ dataPrescalerMask: val }, () => this.generateFilterConfig());
                            }
                          }}
                          placeholder=""
                          title="Example: Blank matches all bytes, FF matches 8 bytes, FFFFFFFFFFFFFFFF matches 64 bytes"
                          style={{ fontFamily: "monospace" }}
                        />
                      )}
                      <span className="field-description field-description-shift">
                        {this.getPrescalerType() === "count" && "Accept every Nth message (1-256)"}
                        {this.getPrescalerType() === "time" && "Minimum time between messages (1-4194304 ms)"}
                        {this.getPrescalerType() === "data" && "Hex mask for data change detection"}
                      </span>
                    </div>
                  )}

                  {/* Merge mode radio buttons - single line with reduced gap */}
                  <div className="form-group pl0 field-string" style={{ marginBottom: "10px" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                      <label style={{ display: "flex", alignItems: "center", fontSize: "12px", cursor: "pointer", marginBottom: "0px" }}>
                        <input
                          type="radio"
                          name="filterMergeMode"
                          value="replace"
                          checked={this.state.filterMergeMode === "replace"}
                          onChange={(e) => this.setState({ filterMergeMode: e.target.value }, () => this.generateFilterConfig())}
                          style={{ marginRight: "4px" }}
                        />
                        <span style={{ position: "relative", top: "1px" }}>Replace</span>
                      </label>
                      <label style={{ display: "flex", alignItems: "center", fontSize: "12px", cursor: "pointer", marginBottom: "0px" }}>
                        <input
                          type="radio"
                          name="filterMergeMode"
                          value="append_top"
                          checked={this.state.filterMergeMode === "append_top"}
                          onChange={(e) => this.setState({ filterMergeMode: e.target.value }, () => this.generateFilterConfig())}
                          style={{ marginRight: "4px" }}
                        />
                        <span style={{ position: "relative", top: "1px" }}>Append (top)</span>
                      </label>
                      <label style={{ display: "flex", alignItems: "center", fontSize: "12px", cursor: "pointer", marginBottom: "0px" }}>
                        <input
                          type="radio"
                          name="filterMergeMode"
                          value="append_bottom"
                          checked={this.state.filterMergeMode === "append_bottom"}
                          onChange={(e) => this.setState({ filterMergeMode: e.target.value }, () => this.generateFilterConfig())}
                          style={{ marginRight: "4px" }}
                        />
                        <span style={{ position: "relative", top: "1px" }}>Append (bottom)</span>
                      </label>
                    </div>
                    <span className="field-description field-description-shift">
                      The new filters can either replace existing filters on the affected channel(s) or be appended at the top/bottom of the existing filters. If you e.g. wish to prescale 5 specific IDs and then log everything else as-is, you can append the 5 ID filters at the top of the default filters.
                    </span>
                  </div>

                  {/* Selection summary */}
                  <div style={{ fontSize: "12px", color: "#666", marginBottom: "10px" }}>
                    Selected: {mergedEntries.filter(e => e.selected).length} entries
                    {(() => {
                      const selected = mergedEntries.filter(e => e.selected);
                      const count11Bit = selected.filter(e => !e.isGroup && e.idInt <= 0x7FF).length;
                      const count29Bit = selected.filter(e => e.isGroup || e.idInt > 0x7FF).length;
                      const sizePercent = selected.reduce((sum, e) => sum + (e.isGroup ? (e.groupedPercentage || 0) : (e.percentage || 0)), 0);
                      return ` (${count11Bit} 11-bit, ${count29Bit} 29-bit) | ${sizePercent.toFixed(1)}%`;
                    })()}
                  </div>

                  {/* Action buttons */}
                  {(() => {
                    const isFirmwareSupported = this.isFirmwareVersionSupported();
                    const isCanmod = this.props.deviceType === "CANmod";
                    const isCanmodRouter = isCanmod && this.isCanmodRouter();
                    const minFirmware = isCanmod ? MIN_FIRMWARE_CANMOD_ROUTER : MIN_FIRMWARE_CANEDGE;

                    // For CANmod, only CANmod.router is supported
                    const isDeviceSupported = !isCanmod || isCanmodRouter;

                    return (
                      <React.Fragment>
                        <div style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
                          <button
                            className="btn btn-primary"
                            onClick={this.onMerge}
                            disabled={!this.props.formData || Object.keys(this.props.formData).length === 0 || this.state.mergedConfigValid !== true || !isFirmwareSupported || !isDeviceSupported}
                          >
                            Merge files
                          </button>
                        </div>
                        {/* Show reason why merge is disabled */}
                        {(() => {
                          const mergeDisabled = !this.props.formData || Object.keys(this.props.formData).length === 0 || this.state.mergedConfigValid !== true || !isFirmwareSupported || !isDeviceSupported;
                          if (!mergeDisabled) return null;

                          let reason = "";
                          if (!this.props.formData || Object.keys(this.props.formData).length === 0) {
                            reason = "No configuration file loaded";
                          } else if (!isDeviceSupported) {
                            reason = "Only CANmod.router is supported for CANmod devices";
                          } else if (!isFirmwareSupported) {
                            reason = `Merging requires firmware ${minFirmware}.XX+ - please update your device`;
                          } else if (this.state.mergedConfigValid === "Unknown") {
                            reason = "No filters selected";
                          } else if (this.state.mergedConfigValid === false) {
                            reason = "Generated filter configuration is invalid";
                          }

                          return reason ? (
                            <div style={{ fontSize: "12px", color: "#d9534f", marginTop: "8px" }}>
                              {reason}
                            </div>
                          ) : null;
                        })()}
                      </React.Fragment>
                    );
                  })()}

                  {/* Preview toggle (Download JSON lives at the bottom of the preview) */}
                  {Object.keys(this.state.generatedFilterConfig).length > 0 && (
                    <CollapsiblePreview
                      open={this.state.showFilterPreview}
                      onToggle={() => this.setState({ showFilterPreview: !this.state.showFilterPreview })}
                      data={this.state.generatedFilterConfig}
                      onDownload={this.onDownload}
                    />
                  )}
                </div>
              );
            })()}
          </div>
        )}


        {/* Spacer */}
        <div><br /><br /><br /><br /><br /><br /></div>
      </div>
    );
  }
}

const mapStateToProps = (state) => {
  return {
    formData: state.editor.formData,
    schemaContent: state.editor.schemaContent,
    editorConfigFiles: state.editor.editorConfigFiles,
    detectedDeviceType: state.editor.detectedDeviceType,
  };
};

const mapDispatchToProps = (dispatch) => {
  return {
    setConfigContent: (content) =>
      dispatch(actionsEditor.setConfigContent(content)),
    setUpdatedFormData: (formData) =>
      dispatch(actionsEditor.setUpdatedFormData(formData)),
  };
};

export default connect(mapStateToProps, mapDispatchToProps)(FilterBuilderTool);
