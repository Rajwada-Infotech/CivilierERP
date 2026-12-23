import type { ProjectFields } from "./ProjectFields";

interface LocationTabProps {
  fields: ProjectFields;
}

/** Form, Location tab: address and map coordinates. */
export function LocationTab({ fields }: LocationTabProps) {
  const { fi } = fields;
  return (
    <div className="grid grid-cols-2 md:grid-cols-3 gap-4">
      <div className="col-span-full">
        <p className="text-xs text-muted-foreground mb-3">
          Enter the project's structured address and optional GPS
          coordinates.
        </p>
      </div>
      <div className="col-span-full md:col-span-2">
        {fi(
          "Address Line 1",
          "addressLine1",
          "text",
          "Street / Building / Plot",
        )}
      </div>
      <div className="col-span-full md:col-span-2">
        {fi(
          "Address Line 2",
          "addressLine2",
          "text",
          "Area / Locality",
        )}
      </div>
      <div className="col-span-full md:col-span-2">
        {fi(
          "City/District",
          "addressLine3",
          "text",
          "City / District",
        )}
      </div>
      {fi("ZIP Code", "zipCode", "text", "e.g. 400001")}
      {fi("Latitude", "latitude", "text", "e.g. 19.0760")}
      {fi("Longitude", "longitude", "text", "e.g. 72.8777")}
    </div>
  );
}
