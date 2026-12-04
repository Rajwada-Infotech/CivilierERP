import React from "react";
import { Navigate } from "react-router-dom";

const ProjectTypeMaster: React.FC = () => <Navigate to="/admin/masters/project?tab=types" replace />;

export default ProjectTypeMaster;
