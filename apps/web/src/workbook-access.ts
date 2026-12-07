const DATABASE_NAME = "applyflow-workbook-access";
const STORE_NAME = "selection";
const SELECTION_KEY = "selected-workbook";

export interface WorkbookSelection {
  directoryHandle: FileSystemDirectoryHandle;
  workbookName: string;
}

declare global {
  interface FileSystemHandle {
    queryPermission(descriptor: {
      mode: "read" | "readwrite";
    }): Promise<PermissionState>;
    requestPermission(descriptor: {
      mode: "read" | "readwrite";
    }): Promise<PermissionState>;
  }

  interface FileSystemDirectoryHandle {
    entries(): AsyncIterableIterator<[string, FileSystemHandle]>;
  }

  interface Window {
    showDirectoryPicker?: (options?: {
      mode?: "read" | "readwrite";
    }) => Promise<FileSystemDirectoryHandle>;
  }
}

export function isDirectoryPickerSupported(): boolean {
  return typeof window !== "undefined" && "showDirectoryPicker" in window;
}

export async function chooseWorkbookDirectory(): Promise<FileSystemDirectoryHandle> {
  const picker = window.showDirectoryPicker;
  if (!picker) {
    throw new Error(
      "Workbook access is supported in Chrome or Edge. Open ApplyFlow there to choose a workbook folder.",
    );
  }
  return picker({ mode: "readwrite" });
}

export async function listWorkbookNames(
  directoryHandle: FileSystemDirectoryHandle,
): Promise<string[]> {
  const names: string[] = [];
  for await (const [name, handle] of directoryHandle.entries()) {
    if (handle.kind === "file" && name.toLocaleLowerCase().endsWith(".xlsx")) {
      names.push(name);
    }
  }
  return names.sort((left, right) => left.localeCompare(right));
}

export async function ensureWorkbookPermission(
  directoryHandle: FileSystemDirectoryHandle,
): Promise<void> {
  const permission = { mode: "readwrite" as const };
  const current = await directoryHandle.queryPermission(permission);
  const granted =
    current === "granted"
      ? current
      : await directoryHandle.requestPermission(permission);
  if (granted !== "granted") {
    throw new Error(
      "ApplyFlow needs read and write access to the selected folder to update your workbook. Select the folder again to grant access.",
    );
  }
}

export async function loadWorkbookSelection(): Promise<WorkbookSelection | null> {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, "readonly");
    const request = transaction.objectStore(STORE_NAME).get(SELECTION_KEY);
    request.onsuccess = () => {
      resolve((request.result as WorkbookSelection | undefined) ?? null);
    };
    request.onerror = () => {
      reject(new Error("Could not read the saved workbook selection."));
    };
    transaction.oncomplete = () => database.close();
    transaction.onerror = () => {
      database.close();
      reject(new Error("Could not read the saved workbook selection."));
    };
    transaction.onabort = () => {
      database.close();
      reject(new Error("Could not read the saved workbook selection."));
    };
  });
}

export async function saveWorkbookSelection(
  selection: WorkbookSelection,
): Promise<void> {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, "readwrite");
    transaction.objectStore(STORE_NAME).put(selection, SELECTION_KEY);
    transaction.oncomplete = () => {
      database.close();
      resolve();
    };
    transaction.onerror = () => {
      database.close();
      reject(
        new Error("Could not save the workbook selection on this device."),
      );
    };
    transaction.onabort = () => {
      database.close();
      reject(
        new Error("Could not save the workbook selection on this device."),
      );
    };
  });
}

async function openDatabase(): Promise<IDBDatabase> {
  if (typeof indexedDB === "undefined") {
    throw new Error(
      "This browser cannot remember workbook access. Use current Chrome or Edge.",
    );
  }
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(STORE_NAME);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      reject(new Error("Could not open local workbook settings."));
    };
    request.onblocked = () => {
      reject(
        new Error("Close other ApplyFlow tabs to update workbook settings."),
      );
    };
  });
}
