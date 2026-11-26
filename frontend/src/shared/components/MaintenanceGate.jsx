import React, { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { getMaintenanceStatus } from '../../core/api/services/maintenance.service';
import MaintenanceOverlay from './MaintenanceOverlay';
import { maintenanceBlocks } from '../config/staffRoutes';

const MaintenanceGate = ({ children }) => {
  const location = useLocation();
  const [maintenance, setMaintenance] = useState({
    active: false,
    message: '',
    scheduledEnd: null,
    checked: false,
  });

  useEffect(() => {
    let cancelled = false;

    const checkMaintenance = async () => {
      try {
        const result = await getMaintenanceStatus();
        if (!cancelled && result?.success) {
          setMaintenance({
            active: result.data?.maintenanceMode === true,
            message: result.data?.maintenanceMessage || '',
            scheduledEnd: result.data?.scheduledEnd || null,
            checked: true,
          });
        }
      } catch {
        if (!cancelled) {
          setMaintenance((prev) => ({ ...prev, checked: true }));
        }
      }
    };

    checkMaintenance();
    const interval = setInterval(checkMaintenance, 60000);

    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [location.pathname]);

  const shouldShowOverlay =
    maintenance.checked &&
    maintenance.active &&
    maintenanceBlocks(location.pathname);

  return (
    <>
      {children}
      {shouldShowOverlay && (
        <MaintenanceOverlay
          message={maintenance.message}
          scheduledEnd={maintenance.scheduledEnd}
        />
      )}
    </>
  );
};

export default MaintenanceGate;
