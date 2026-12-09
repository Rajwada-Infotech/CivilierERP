"use strict";
// Legal lists — Locations. Moved unchanged from masterConfig.js; assembled there in this order.
const { ACTIVE, PHONE, lookup } = require("./shared");

module.exports = {
  // ── Locations ───────────────────────────────────────────────────────────────────────────────────
  district: {
    title: "District", group: "Locations", pageKey: "legal-district-master", table: "LegalDistrict", pk: "DistrictId",
    desc: "Districts the company's land and registration offices sit in.",
    label: "DistrictName", orderBy: "State, DistrictName",
    unique: [["State", "DistrictName"], "This district already exists in this state"],
    fields: [
      { name: "DistrictName", label: "District", type: "text", required: true, max: 100 },
      { name: "DistrictCode", label: "District code", type: "text", max: 20, upper: true },
      { name: "State", label: "State", type: "text", required: true, max: 100, default: "West Bengal" },
      ACTIVE,
    ],
  },
  "sub-division": {
    title: "Sub-Division", group: "Locations", pageKey: "legal-sub-division-master", table: "LegalSubDivision", pk: "SubDivisionId",
    desc: "Sub-divisions of a district.",
    label: "SubDivisionName", orderBy: "DistrictId, SubDivisionName",
    unique: [["DistrictId", "SubDivisionName"], "This sub-division already exists in this district"],
    fields: [
      { name: "DistrictId", label: "District", type: "ref", ref: "district", required: true },
      { name: "SubDivisionName", label: "Sub-division", type: "text", required: true, max: 150 },
      ACTIVE,
    ],
  },
  block: {
    title: "Block", group: "Locations", pageKey: "legal-block-master", table: "LegalBlock", pk: "BlockId",
    desc: "Community development blocks, under a district and sub-division.",
    label: "BlockName", orderBy: "DistrictId, BlockName",
    unique: [["DistrictId", "BlockName"], "This block already exists in this district"],
    fields: [
      { name: "DistrictId", label: "District", type: "ref", ref: "district", required: true },
      { name: "SubDivisionId", label: "Sub-division", type: "ref", ref: "sub-division", filterBy: "DistrictId" },
      { name: "BlockName", label: "Block", type: "text", required: true, max: 150 },
      ACTIVE,
    ],
  },
  "location-type": lookup("location-type", "Land Location Type", "Locations", "Rural, urban, municipal, industrial…"),
  municipality: {
    title: "Municipality", group: "Locations", pageKey: "legal-municipality-master", table: "LegalMunicipality", pk: "MunicipalityId",
    desc: "Municipalities, corporations and panchayats — the local body for building sanction and mutation.",
    label: "BodyName", orderBy: "DistrictId, BodyName",
    unique: [["DistrictId", "BodyName"], "This local body already exists in this district"],
    fields: [
      { name: "DistrictId", label: "District", type: "ref", ref: "district", required: true },
      { name: "BodyName", label: "Local body name", type: "text", required: true, max: 150 },
      { name: "BodyType", label: "Local body type", type: "select", required: true, options: ["Municipal Corporation", "Municipality", "Notified Area Authority", "Development Authority", "Gram Panchayat", "Panchayat Samiti"], default: "Municipality" },
      { name: "WardCount", label: "Number of wards", type: "int", min: 1 },
      PHONE,
      { name: "Address", label: "Office address", type: "textarea", max: 500 },
      ACTIVE,
    ],
  },
  "police-station": {
    title: "Police Station", group: "Locations", pageKey: "legal-police-station-master", table: "LegalPoliceStation", pk: "PoliceStationId",
    desc: "Police stations whose jurisdiction a parcel falls under, as written in deeds.",
    label: "StationName", orderBy: "DistrictId, StationName",
    unique: [["DistrictId", "StationName"], "This police station already exists in this district"],
    fields: [
      { name: "DistrictId", label: "District", type: "ref", ref: "district", required: true },
      { name: "StationName", label: "Police station", type: "text", required: true, max: 150 },
      PHONE,
      { name: "Address", label: "Address", type: "textarea", max: 500 },
      ACTIVE,
    ],
  },
  village: {
    title: "Village", group: "Locations", pageKey: "legal-village-master", table: "LegalVillage", pk: "VillageId",
    desc: "Villages / localities, with their police station, local body and revenue Mouza.",
    label: "VillageName", orderBy: "DistrictId, VillageName",
    unique: [["DistrictId", "VillageName"], "This village already exists in this district"],
    fields: [
      { name: "DistrictId", label: "District", type: "ref", ref: "district", required: true },
      { name: "VillageName", label: "Village / locality", type: "text", required: true, max: 150 },
      { name: "PoliceStationId", label: "Police station", type: "ref", ref: "police-station", filterBy: "DistrictId" },
      { name: "MunicipalityId", label: "Municipality / local body", type: "ref", ref: "municipality", filterBy: "DistrictId" },
      { name: "BlockId", label: "Block", type: "ref", ref: "block", filterBy: "DistrictId" },
      { name: "MouzaId", label: "Revenue Mouza", type: "ref", ref: "mouza", filterBy: "DistrictId", blankOk: true },
      { name: "Pincode", label: "Pincode", type: "text", max: 10, pattern: "^[0-9]{6}$", patternMsg: "Pincode must be 6 digits" },
      ACTIVE,
    ],
  },

};
