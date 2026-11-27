const { listen, emit } = window.__TAURI__.event;
import {
  exportDtcs,
  addGraphDropdownOption,
  appendTerminalOutput,
  addNotification,
  listenExpandPID,
} from "./features.js";
import {
  saveConnectionConfig,
  updateUnitConversionDropdowns,
} from "./settings.js";
import { renderDtcList } from "./explain/panel.js";
import { sensorLabel, renderConnectionLabels } from "./i18n.js";
import { placeCard, findCard, refreshDashboardNote } from "./dashboard.js";

const connectionLabel = document.getElementById("connection-label");
const connectionIcon = document.getElementById("connection-icon");
const replayResponses = document.getElementById("replay-responses");
const recordResponses = document.getElementById("record-responses");
const connectButton = document.getElementById("btn-connect");
const disconnectButton = document.getElementById("btn-disconnect");
const demoStatus = document.getElementById("demo-status");

listen("update-card", (event) => {
  if (window.obdViewPaused) return;

  const { name, unit, value } = event.payload;
  const noData = unit.toLowerCase() === "no data";
  const valueText = noData ? "N/A " : value.toString() + " ";
  const unitText = noData ? "" : unit;

  let card = findCard(name);

  // create the card if it doesn't exist: a header, then value and unit
  if (!card) {
    card = document.createElement("div");
    const h3 = document.createElement("h3");
    const valueDiv = document.createElement("div");
    const unitSpan = document.createElement("span");

    card.className = "card";
    valueDiv.className = "value";
    unitSpan.className = "unit";

    // English name stays the key; the visible label is localized.
    card.dataset.name = name;
    h3.textContent = sensorLabel(name);
    unitSpan.textContent = unitText;

    valueDiv.appendChild(document.createTextNode(valueText));
    valueDiv.appendChild(unitSpan);
    card.appendChild(h3);
    card.appendChild(valueDiv);

    placeCard(card, !noData);
    return;
  }

  // Don't update card data.
  if (card.classList.contains("dimmed")) {
    return;
  }

  const valueElem = card.querySelector(".value");
  const textNode = valueElem
    ? Array.from(valueElem.childNodes).find((node) => node.nodeType === Node.TEXT_NODE)
    : null;
  if (textNode) {
    textNode.textContent = valueText;
    valueElem.querySelector(".unit").textContent = unitText;
  }

  // a sensor can start or stop answering; move it between sections
  placeCard(card, !noData);

  // update any graphs that might be using this
  emit("update-graphs", { name, value, unit });
});

listen("vehicle-details", (event) => {
  const vin = document.querySelector(".vin");
  const makeModel = document.querySelector(".car-model");

  if (!hideVin) {
    vin.textContent = "VIN: " + event.payload.vin.toUpperCase();
  } else {
    vin.textContent =
      "VIN: " + event.payload.vin.toUpperCase().slice(0, 6) + "*".repeat(12);
  }

  makeModel.textContent = (
    event.payload.make +
    " " +
    event.payload.model
  ).toUpperCase();
});

listen("connection-status", async (event) => {
  const protocolDropdown = document.getElementById("protocol-menu");
  const protocolSelected = document.getElementById("protocol-selected");
  const status = document.getElementById("connection-details");

  if (event.payload.connected) {
    if (window.connected) return;

    const serialPort = event.payload.serialPort;
    const baudRate = event.payload.baudRate;
    const protocol = event.payload.protocol;

    window.connectionPort = serialPort.toUpperCase();
    renderConnectionLabels();
    refreshDashboardNote();
    connectionIcon.src = "/assets/icons/connected.png";
    window.connected = true;

    // Features only accessible in real mode
    if (serialPort !== "DEMO MODE") {
      recordResponses.disabled = false;
      replayResponses.disabled = false;
    } else
      // show demo mode status
      demoStatus.style.display = "flex";

    connectButton.disabled = true;
    disconnectButton.disabled = false;

    document.getElementById("baud-rate-selected").textContent = baudRate;
    document.getElementById("serial-port-selected").textContent = serialPort;
    protocolSelected.dataset.value = protocol;
    protocolSelected.textContent = protocolDropdown.querySelector(
      `li[data-value="${protocol}"]`,
    ).textContent;

    window.connectionConfig = {
      serialPort: serialPort,
      baudRate: baudRate,
      protocol: parseInt(protocol),
    };

    addNotification("CONNECTED VIA ELM", event.payload.message);

    saveConnectionConfig();

    if (window.autoCheckCodes) {
      emit("get-dtcs");
    }

    if (window.unitPreferences) {
      emit("set-unit-preferences", window.unitPreferences);
      updateUnitConversionDropdowns();
    }

    if (serialPort === "DEMO MODE") {
      await new Promise((r) => setTimeout(r, 15000));
      emit("get-pids");
      await new Promise((r) => setTimeout(r, 2000));
      emit("get-readiness-tests");
    } else {
      await new Promise((r) => setTimeout(r, 7000));
      emit("get-pids");
      await new Promise((r) => setTimeout(r, 2000));
      emit("get-readiness-tests");
    }
  } else {
    if (!window.connected) return;

    window.connectionPort = null;
    renderConnectionLabels();
    refreshDashboardNote();
    connectionIcon.src = "/assets/icons/not-connected.png";
    window.connected = false;
    recordResponses.disabled = true;
    replayResponses.disabled = true;
    connectButton.disabled = false;
    disconnectButton.disabled = true;

    addNotification("DISCONNECTED FROM ELM", event.payload.message);

    if (demoStatus.style.display !== "none") demoStatus.style.display = "none";
  }
});

listen("update-pids", (event) => {
  const pids = event.payload;
  const pidList = document.getElementById("pid-list");
  pidList.innerHTML = ``;

  for (const pidInfo of pids) {
    const pidGroup = document.createElement("div");
    pidGroup.className = "pid-group";
    pidGroup.innerHTML = `
        <div class="pid-container" ${!pidInfo.supported ? 'style="opacity: 0.15"' : ""} >
            <div class="info-row">
            <button class="arrow-icon"><img src="/assets/icons/arrow-icon.png"></button>
            <span class="name" data-prefix="${pidInfo.supported ? "[SUPPORTED]" : "[UNSUPPORTED]"}" data-name="${pidInfo.pidName}">${pidInfo.supported ? "[SUPPORTED]" : "[UNSUPPORTED]"}  ${sensorLabel(pidInfo.pidName).toUpperCase()}</span>
            </div>
            <div class="pid-details" style="display: none; height: 0;">
            <div class="pid-data-columns">
                <div class="pid-column">
                <div class="pid-label">MODE</div>
                <div class="pid-value">$${pidInfo.mode}</div>
                </div>
                <div class="pid-column">
                <div class="pid-label">PID</div>
                <div class="pid-value">${pidInfo.pid}</div>
                </div>
                <div class="pid-column">
                <div class="pid-label">COMMAND</div>
                <div class="pid-value">${pidInfo.mode + pidInfo.pid}</div>
                </div>
                <div class="pid-column">
                <div class="pid-label">EQUATION</div>
                <div class="pid-value">${pidInfo.formula == "" ? "??" : pidInfo.formula}</div>
                </div>
                <div class="pid-column">
                <div class="pid-label">UNIT</div>
                <div class="pid-value">${pidInfo.unit == "" ? "??" : pidInfo.unit.toUpperCase()}</div>
                </div>
            </div>
            <button class="pid-button" id="remove-pid">REMOVE</button>
            </div>
        </div>
        `;

    pidList.appendChild(pidGroup);

    listenExpandPID(pidGroup);

    addGraphDropdownOption(
      pidInfo.pid,
      pidInfo.pidName,
      pidInfo.unit,
      pidInfo.formula,
    );
  }

  // Increment results counter
  const header = document.getElementById("pid-list-header");
  if (header.textContent != "Parameters (" + pidList.children.length + ")") {
    addNotification("PID INDEX", "Updated list of supported parameter ID's.");
  }

  header.textContent = "Parameters (" + pidList.children.length + ")";
});

const dtcList = document.getElementById("dtc-list");
const dtcHeader = document.getElementById("dtc-header");

listen("update-dtcs", (event) => {
  const dtcs = event.payload || [];
  renderDtcList(dtcs);

  if (dtcs.length && window.autoSaveCodes) {
    exportDtcs(true);
  }
});

const serialPortMenu = document.getElementById("serial-port-dropdown-menu");
const serialPortSelected = document.getElementById("serial-port-selected");
const baudRateSelected = document.getElementById("baud-rate-selected");

listen("update-serial-ports", (event) => {
  serialPortMenu.innerHTML = "";

  const demoModePortOption = document.createElement("li"); 
  demoModePortOption.textContent = "DEMO MODE";
  demoModePortOption.dataset.value = "DEMO MODE";
  serialPortMenu.appendChild(demoModePortOption);

  demoModePortOption.addEventListener("click", () => {
    baudRateSelected.textContent = "0";
  })

  if (!event.payload) {
    return;
  }
  
  console.log("received serial ports:", event);

  for (const [port, baudRate] of event.payload) {
    // append serial port connect option
    const portOption = document.createElement("li");
    portOption.textContent = port;
    portOption.dataset.value = port;
    if (port.toUpperCase().startsWith("BLUETOOTH")) portOption.classList.add("bt-port");
    serialPortMenu.appendChild(portOption);

    portOption.addEventListener("click", () => {
      baudRateSelected.textContent = baudRate;
    });
  }

  const refreshButton = document.getElementById("refresh-serial-ports");
  const refreshIcon = refreshButton.querySelector("svg");

  refreshIcon.classList.remove("spinning");
});

const readinessTests = document.getElementById("readiness-tests-list");
listen("update-readiness-tests", (event) => {
  readinessTests.innerHTML = ``;

  addNotification("READINESS TESTS", "Updated I/M readiness test information.");

  const tests = event.payload;
  for (const test of tests) {
    const testRow = document.createElement("div");
    testRow.className = "info-row";
    testRow.style = "justify-content: space-between;";
    testRow.innerHTML = `
<div class="name" id="test-name" style="flex: 2; font-weight: 700; color: #f7f3ff;">TEST: ${test.name}</div>
    <div class="name" id="test-availability" style="flex: 1; font-size: 0.97rem; font-weight: 500; text-transform: uppercase; color: #d4dadf;">${test.available ? "COMPLETE" : "NOT COMPLETE"}</div>
      <div class="name" id="test-completeness" style="flex: 1; font-size: 0.97rem; font-weight: 500; text-transform: uppercase; color: #d4dadf;">${test.complete ? "READY" : "NOT READY"}</div>

    `;

    readinessTests.appendChild(testRow);
  }
});

listen("update-command-output", (event) => {
  appendTerminalOutput(event.payload);
});

const exportButton = document.getElementById("vin-export");

// show vehicle info if no error
listen("decode-vin-result", (event) => {
  const data = event.payload;
  addNotification("VIN DECODING", data.error_msg);

  const container = document.getElementById("vin-container");
  if (!container) {
    return;
  }

  container.innerHTML = "";

  // show all fields
  for (const [key, value] of Object.entries(event.payload)) {
    if (key === "error_msg" || value == "N/A" || value == "-1") continue;

    const name = key.replaceAll("_", " ").toUpperCase();

    const card = document.createElement("div");
    const h3 = document.createElement("h3");
    const valueDiv = document.createElement("div");

    card.className = "card";
    valueDiv.className = "value";

    h3.textContent = name;
    valueDiv.textContent = value.toUpperCase();
    valueDiv.style.fontSize = "1.3rem";
    valueDiv.style.wordBreak = "break-word";
    valueDiv.style.whiteSpace = "normal";
    valueDiv.style.maxWidth = "320px";

    // append elements to card
    card.appendChild(h3);
    card.appendChild(valueDiv);

    container.appendChild(card);
  }

  exportButton.disabled = false;
});

listen("display-notification", (event) => {
  const title = event.payload.title;
  const desc = event.payload.description;
  console.log(title, desc);
  
  addNotification(title, desc);
});