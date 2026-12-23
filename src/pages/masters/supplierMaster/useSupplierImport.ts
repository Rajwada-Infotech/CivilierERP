import React, { useRef, useState } from "react";
import { toast } from "sonner";
import { addRecord } from "@/api/accountHeadApi";
import { exportToCsv, parseCsv } from "@/lib/export";
import {
  ALL_CATEGORY_VALUES, CSV_HEADERS, GST_STATES, GST_TYPES, SUPPLIER_CSV_TEMPLATE_COLUMNS,
  lheadTypeForVendorType, vendorTypeFromCategory,
} from "./constants";
import { buildPayload } from "./formHelpers";
import type { AccountGroup, ImportRowResult, SupplierForm } from "./types";

/** Vendor CSV: the blank template, and importing a filled-in file row by row. `onImported` runs when any row was added. */
export function useSupplierImport(accountGroups: AccountGroup[], onImported: () => void) {
  const importFileInputRef = useRef<HTMLInputElement>(null);
  const [importing, setImporting] = useState(false);
  const [importResults, setImportResults] = useState<ImportRowResult[] | null>(
    null,
  );

  const handleDownloadTemplate = () => {
    exportToCsv([], SUPPLIER_CSV_TEMPLATE_COLUMNS, "vendor-master-template");
    toast.success("Template downloaded — fill it in and use Import.");
  };

  const handleImportClick = () => {
    importFileInputRef.current?.click();
  };

  const handleImportFileChange = async (
    e: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const file = e.target.files?.[0];
    // Allow picking the same filename again later.
    e.target.value = "";
    if (!file) return;

    if (!file.name.toLowerCase().endsWith(".csv")) {
      toast.warning("Please select a .csv file.");
      return;
    }

    setImporting(true);
    setImportResults(null);
    try {
      const text = await file.text();
      const rows = parseCsv(text);

      if (rows.length === 0) {
        toast.error("The CSV file has no data rows.");
        setImporting(false);
        return;
      }

      const results: ImportRowResult[] = [];

      // Sequential, not Promise.all — keeps row order in the result list
      // predictable and avoids hammering the API with N parallel inserts.
      for (let i = 0; i < rows.length; i++) {
        const raw = rows[i];
        const rowNum = i + 2; // +1 for header row, +1 for 1-based numbering
        const nameForLog = raw[CSV_HEADERS.name] || "(blank)";

        try {
          const name = (raw[CSV_HEADERS.name] || "").trim();
          const pan = (raw[CSV_HEADERS.pan] || "").trim();
          const password = (raw[CSV_HEADERS.password] || "").trim();
          const contactPerson = (raw[CSV_HEADERS.contactPerson] || "").trim();
          const phone = (raw[CSV_HEADERS.phone] || "").trim();
          const email = (raw[CSV_HEADERS.email] || "").trim();
          const gst = (raw[CSV_HEADERS.gst] || "").trim();
          const address = (raw[CSV_HEADERS.address] || "").trim();
          const categoryRaw = (raw[CSV_HEADERS.category] || "").trim();
          const gstTypeRaw = (raw[CSV_HEADERS.gstType] || "").trim();
          const gstStateRaw = (raw[CSV_HEADERS.gstState] || "").trim();
          const groupRaw = (raw[CSV_HEADERS.group] || "").trim();
          const statusRaw = (raw[CSV_HEADERS.status] || "")
            .trim()
            .toLowerCase();

          if (!name) throw new Error("Vendor Name is required");
          if (!pan) throw new Error("PAN is required");
          // Password is optional on import — left blank, the backend defaults
          // the login to "123456" (changeable later from the Edit form).
          if (password && password.length < 6)
            throw new Error("Password must be at least 6 characters");

          // Category is optional — validate against the known list when given.
          const category = categoryRaw
            ? ALL_CATEGORY_VALUES.find(
                (c) => c.toLowerCase() === categoryRaw.toLowerCase(),
              )
            : "";
          if (categoryRaw && !category)
            throw new Error(
              `Category must be one of ${ALL_CATEGORY_VALUES.join(", ")} (got "${categoryRaw}")`,
            );

          // GST Type is optional — when given must be Registered/Unregistered.
          const gstType = gstTypeRaw
            ? GST_TYPES.find(
                (t) => t.toLowerCase() === gstTypeRaw.toLowerCase(),
              )
            : "";
          if (gstTypeRaw && !gstType)
            throw new Error(
              `GST Type must be "Registered" or "Unregistered" (got "${gstTypeRaw}")`,
            );
          if (gstType === "Registered" && !gst)
            throw new Error(
              "GSTIN is required when GST Type is Registered",
            );

          // GST State is optional — validate against the known state list when given.
          const gstState = gstStateRaw
            ? GST_STATES.find(
                (s) => s.toLowerCase() === gstStateRaw.toLowerCase(),
              )
            : "";
          if (gstStateRaw && !gstState)
            throw new Error(`Unrecognized GST State "${gstStateRaw}"`);

          // Group Name is optional — resolved to the account group's ID by name.
          let groupId: string = "";
          if (groupRaw) {
            const match = accountGroups.find(
              (g) => g.name.toLowerCase() === groupRaw.toLowerCase(),
            );
            if (!match) throw new Error(`Group not found: "${groupRaw}"`);
            groupId = match._id;
          }

          // Status defaults to Active when left blank, matching the form's default.
          const isActive =
            statusRaw === "" || statusRaw === "active"
              ? true
              : statusRaw === "inactive"
                ? false
                : null;
          if (isActive === null)
            throw new Error(
              `Status must be "Active" or "Inactive" (got "${raw[CSV_HEADERS.status]}")`,
            );

          const rowForm: SupplierForm = {
            LHeadName: name,
            LHeadContactPerson: contactPerson,
            LHeadPhone: phone,
            LHeadEmail: email,
            LGST: gst,
            LHeadPan: pan,
            supplierCategory: category || "",
            LGSTType: gstType || "",
            LGSTState: gstState || "",
            LHeadAddress: address,
            LBelongsTo: groupId,
            LHeadStatus: isActive,
            // Same service-category rule as the form's dropdown — see its
            // onChange handler above.
            isTdsApplicable: category === "Services",
            tdsLimitApplicable: true,
            SupplierPassword: password,
            // CSV template has no bank-details columns — always blank on import.
            bankAccountNo: "",
            bankIfscCode: "",
            bankName: "",
            bankBranchCode: "",
            suppliedItemIds: [],
          };

          await addRecord(
            buildPayload(rowForm),
            lheadTypeForVendorType(vendorTypeFromCategory(rowForm.supplierCategory)),
          );
          results.push({ row: rowNum, name, status: "success" });
        } catch (err: any) {
          results.push({
            row: rowNum,
            name: nameForLog,
            status: "error",
            message: err?.message || "Unknown error",
          });
        }
      }

      setImportResults(results);
      const successCount = results.filter((r) => r.status === "success").length;
      const errorCount = results.length - successCount;

      if (successCount > 0) {
        onImported();
      }
      if (errorCount === 0) {
        toast.success(
          `Imported ${successCount} vendor${successCount === 1 ? "" : "s"} ✓`,
        );
      } else if (successCount === 0) {
        toast.error(
          `Import failed for all ${errorCount} row${errorCount === 1 ? "" : "s"}.`,
        );
      } else {
        toast.warning(
          `Imported ${successCount} of ${results.length} rows — ${errorCount} failed. See details.`,
        );
      }
    } catch (err: any) {
      toast.error(
        "Couldn't read CSV file: " + (err?.message || "Unknown error"),
      );
    } finally {
      setImporting(false);
    }
  };

  return {
    importFileInputRef, importing, importResults, setImportResults,
    handleDownloadTemplate, handleImportClick, handleImportFileChange,
  };
}
