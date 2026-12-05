import storageRepository from "../repositories/storageRepository";
import dbRepository from "../repositories/dbRepository";
import customToDoListIdsRepository from "../repositories/customToDoListIdsRepository";
import { Toast, Modal } from "bootstrap";
import migrations from "../migrations/migrations";
import isElectron from "is-electron";
import moment from "moment";

export default {
  export() {
    var filename = "WeekToDoBackup.wtdb";
    var data = storageRepository.as_json();
    data.todoLists = {};
    data.repeating_events = {};
    data.repeating_events_by_date = {};
    let db_req = dbRepository.open();

    db_req.onsuccess = function (event) {
      var db = event.target.result;
      let request = dbRepository.selectAll(db, "todo_lists");
      request.onsuccess = function () {
        let cursor = request.result;
        if (cursor) {
          data.todoLists[cursor.key] = cursor.value;
          cursor.continue();
        } else {
          getRepeatinEventData(filename, data, event);
        }
      };
    };
  },
  exportTasks(format = "markdown", labels = {}) {
    const resolvedLabels = Object.assign(
      {
        title: "WeekToDo Tasks",
        done: "Done",
        failed: "Failed",
        pending: "Pending",
        dateOrList: "Date / List",
        status: "Status",
        task: "Task",
        time: "Time",
        notes: "Notes",
        subtasks: "Subtasks",
        empty: "No tasks to export.",
      },
      labels
    );
    const todoLists = {};
    let db_req = dbRepository.open();

    db_req.onsuccess = function (event) {
      var db = event.target.result;
      let request = dbRepository.selectAll(db, "todo_lists");
      request.onsuccess = function () {
        let cursor = request.result;
        if (cursor) {
          todoLists[cursor.key] = cursor.value;
          cursor.continue();
        } else {
          const customLists = customToDoListIdsRepository.load() || [];
          const sections = collectTaskSections(todoLists, customLists);
          const dateStamp = moment().format("YYYY-MM-DD");
          if (format === "csv") {
            const csv = formatTasksAsCsv(sections, resolvedLabels);
            createExportLink(
              `WeekToDo-Tasks-${dateStamp}.csv`,
              "\uFEFF" + csv,
              "text/csv;charset=utf-8"
            );
          } else {
            const md = formatTasksAsMarkdown(sections, resolvedLabels, dateStamp);
            createExportLink(
              `WeekToDo-Tasks-${dateStamp}.md`,
              md,
              "text/markdown;charset=utf-8"
            );
          }
        }
      };
    };
  },
  import(event) {
    let fr = readFile(event.target.files);
    fr.onload = function () {
      var toast = new Toast(document.getElementById("invalidFile"));
      try {
        var data = JSON.parse(fr.result);
        if ("config" in data) {
          importData(data);
          migrations.migrate();
        } else {
          toast.show();
        }
      } catch (e) {
        toast.show();
      }
    };
  },
  clear() {
    if (isElectron()) {
      const { ipcRenderer } = require("electron");
      ipcRenderer.send("clear-config");
    }

    storageRepository.clean();
    let db_req = dbRepository.open();
    db_req.onsuccess = function (event) {
      var db = event.target.result;
      let request = dbRepository.clear(db, "todo_lists");
      request.onsuccess = function () {
        let request2 = dbRepository.clear(db, "repeating_events");
        request2.onsuccess = function () {
          let request3 = dbRepository.clear(db, "repeating_events_by_date");
          request3.onsuccess = function () {
            location.reload();
          };
        };
      };
    };
  },
};

function getRepeatinEventData(filename, data, event) {
  var db = event.target.result;
  let request = dbRepository.selectAll(db, "repeating_events");
  request.onsuccess = function () {
    let cursor = request.result;
    if (cursor) {
      data.repeating_events[cursor.key] = cursor.value;
      cursor.continue();
    } else {
      getRepeatinEventByDateData(filename, data, event);
    }
  };
}

function getRepeatinEventByDateData(filename, data, event) {
  var db = event.target.result;
  let request = dbRepository.selectAll(db, "repeating_events_by_date");
  request.onsuccess = function () {
    let cursor = request.result;
    if (cursor) {
      data.repeating_events_by_date[cursor.key] = cursor.value;
      cursor.continue();
    } else {
      let string_data = JSON.stringify(data);
      createExportLink(filename, string_data);
    }
  };
}

function collectTaskSections(todoLists, customLists) {
  const dateRegex = /^\d{8}$/;
  const customNameById = {};
  const customOrder = [];

  if (Array.isArray(customLists)) {
    customLists.forEach((item) => {
      if (item && item.listId) {
        customNameById[item.listId] = item.listName || item.listId;
        customOrder.push(item.listId);
      }
    });
  }

  const dateKeys = Object.keys(todoLists)
    .filter((key) => dateRegex.test(key) && Array.isArray(todoLists[key]) && todoLists[key].length > 0)
    .sort();

  const sections = dateKeys.map((key) => ({
    title: `${key.slice(0, 4)}-${key.slice(4, 6)}-${key.slice(6, 8)}`,
    items: todoLists[key],
  }));

  const seenCustom = new Set();
  customOrder.forEach((id) => {
    if (Array.isArray(todoLists[id]) && todoLists[id].length > 0) {
      seenCustom.add(id);
      sections.push({
        title: customNameById[id] || id,
        items: todoLists[id],
      });
    }
  });

  Object.keys(todoLists)
    .filter((key) => !dateRegex.test(key) && !seenCustom.has(key))
    .sort()
    .forEach((key) => {
      if (Array.isArray(todoLists[key]) && todoLists[key].length > 0) {
        sections.push({
          title: customNameById[key] || key,
          items: todoLists[key],
        });
      }
    });

  return sections;
}

function getTaskStatus(todo, labels) {
  if (todo && todo.checked) {
    return { checkbox: "[x]", label: labels.done };
  }
  if (todo && todo.failed) {
    return { checkbox: "[-]", label: labels.failed };
  }
  return { checkbox: "[ ]", label: labels.pending };
}

function formatTasksAsMarkdown(sections, labels, dateStamp) {
  const lines = [`# ${labels.title} (${dateStamp})`, ""];
  if (!sections.length) {
    lines.push(labels.empty);
    return lines.join("\n") + "\n";
  }

  sections.forEach((section) => {
    lines.push(`## ${section.title}`, "");
    section.items.forEach((todo) => {
      const status = getTaskStatus(todo, labels);
      let line = `- ${status.checkbox} [${status.label}] ${todo.text || ""}`;
      if (todo.time) line += ` \`${todo.time}\``;
      lines.push(line);

      if (todo.desc && String(todo.desc).trim()) {
        String(todo.desc)
          .trim()
          .split(/\r?\n/)
          .forEach((descLine) => {
            lines.push(`  > ${descLine}`);
          });
      }

      if (Array.isArray(todo.subTaskList) && todo.subTaskList.length > 0) {
        todo.subTaskList.forEach((sub) => {
          lines.push(`  - ${sub.checked ? "[x]" : "[ ]"} ${sub.text || ""}`);
        });
      }
    });
    lines.push("");
  });

  return lines.join("\n");
}

function escapeCsvCell(value) {
  const text = value == null ? "" : String(value);
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

function formatTasksAsCsv(sections, labels) {
  const rows = [
    [
      labels.dateOrList,
      labels.status,
      labels.task,
      labels.time,
      labels.notes,
      labels.subtasks,
    ],
  ];

  sections.forEach((section) => {
    section.items.forEach((todo) => {
      const status = getTaskStatus(todo, labels);
      const subtasks = Array.isArray(todo.subTaskList)
        ? todo.subTaskList
            .map((sub) => `${sub.checked ? "[x]" : "[ ]"} ${sub.text || ""}`)
            .join("; ")
        : "";
      rows.push([
        section.title,
        status.label,
        todo.text || "",
        todo.time || "",
        todo.desc ? String(todo.desc).trim() : "",
        subtasks,
      ]);
    });
  });

  return rows.map((row) => row.map(escapeCsvCell).join(",")).join("\r\n") + "\r\n";
}

function createExportLink(filename, fileBody, mimeType = "text/plain;charset=utf-8") {
  var element = document.createElement("a");
  var blobUrl = null;
  if (typeof Blob !== "undefined" && typeof URL !== "undefined" && URL.createObjectURL) {
    const blob = new Blob([fileBody], { type: mimeType });
    blobUrl = URL.createObjectURL(blob);
    element.setAttribute("href", blobUrl);
  } else {
    element.setAttribute("href", `data:${mimeType},` + encodeURIComponent(fileBody));
  }
  element.setAttribute("download", filename);
  element.style.display = "none";
  document.body.appendChild(element);
  element.click();
  document.body.removeChild(element);
  setTimeout(function () {
    if (blobUrl) URL.revokeObjectURL(blobUrl);
    let exportingModal = Modal.getInstance(document.getElementById("exportingModal"));
    if (exportingModal) exportingModal.hide();
  }, 1000);
}

function readFile(files) {
  const fileList = files;
  var fr = null;
  if (fileList[0]) {
    fr = new FileReader();
    fr.readAsText(fileList[0]);
  }
  return fr;
}

function importData(data) {
  importLocalStorageData(data);
  importIndexedDbData(data, "todo_lists");
}

function importLocalStorageData(data) {
  storageRepository.clean();
  var configData = JSON.parse(data.config);
  configData.importing = true;
  data.config = JSON.stringify(configData)
  storageRepository.load_json(data);
}

function importIndexedDbData(a_data, table) {
  var data = a_data;
  let db_req = dbRepository.open();
  db_req.onsuccess = function (event) {
    let db = event.target.result;
    let request = dbRepository.clear(db, table);
    request.onsuccess = function () {
      importDbRecords(db, data, table);
    };
  };
}

function importDbRecords(db, data_a, table) {
  var keys, data;

  if (table == "todo_lists") {
    keys = Object.keys(data_a.todoLists);
    data = data_a.todoLists;
  } else if (table == "repeating_events") {
    if (!('repeating_events' in data_a)) location.reload(); // if not exist is an old data, finish the import and reload
    keys = Object.keys(data_a.repeating_events);
    data = data_a.repeating_events;
  } else {
    keys = Object.keys(data_a.repeating_events_by_date);
    data = data_a.repeating_events_by_date;
  }

  var i = keys.length;
  var req;

  if (i == 0) {
    if (table == "todo_lists") {
      importIndexedDbData(data_a, "repeating_events");
    } else if (table == "repeating_events") {
      importIndexedDbData(data_a, "repeating_events_by_date");
    } else {
      location.reload();
    }
  } else {
    while (i--) {
      req = dbRepository.add(db, table, keys[i], data[keys[i]]);
    }
    req.onsuccess = function () {
      if (table == "todo_lists") {
        importIndexedDbData(data_a, "repeating_events");
      } else if (table == "repeating_events") {
        importIndexedDbData(data_a, "repeating_events_by_date");
      } else {
        location.reload();
      }
    };
  }
}
