const express = require("express");
const managetablerouter_Owner = express.Router();
const areacontroller = require("../../controllers/OwnerPanel/ManageTable/area-controller");
const tablecontroller = require("../../controllers/OwnerPanel/ManageTable/table-controller");
const authmiddleware = require("../../src/auth");
const roleMiddleware = require("../../middlewares/roleMiddleware");
const { requireTenantOwnership } = require("../../middlewares/tenantMiddleware");

managetablerouter_Owner.route("/GetArea/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, areacontroller.get_areas);
managetablerouter_Owner.route("/AddArea/:ownerId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, areacontroller.add_area);
managetablerouter_Owner.route("/EditArea/:ownerId/:areaId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, areacontroller.edit_area);
managetablerouter_Owner.route("/UpdateArea/:ownerId/:areaId").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, areacontroller.update_area);
managetablerouter_Owner.route("/DeleteArea/:ownerId/:areaId").delete(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, areacontroller.delete_area);


managetablerouter_Owner.route("/GetTable/:ownerId/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, tablecontroller.get_tables);
managetablerouter_Owner.route("/GetTablereservationTable/:branchId/:ownerId").get(roleMiddleware, tablecontroller.get_tables_for_reservation);
managetablerouter_Owner.route("/GetReservationFloorAvailability/:ownerId/:branchId").get(roleMiddleware, tablecontroller.get_reservation_floor_availability);
managetablerouter_Owner.route("/SaveFloorLayout/:ownerId/:branchId").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, tablecontroller.save_floor_layout);
managetablerouter_Owner.route("/AddTable/:ownerId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, tablecontroller.add_table);
managetablerouter_Owner.route("/EditTable/:ownerId/:tableId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, tablecontroller.edit_table);
managetablerouter_Owner.route("/UpdateTable_status/:ownerId/:tableId").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, tablecontroller.updatetable_status);
managetablerouter_Owner.route("/UpdateTable/:ownerId/:tableId").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, tablecontroller.update_table);
managetablerouter_Owner.route("/GenerateTableQR/:ownerId/:branchId/:tableId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, tablecontroller.generate_table_qr);
managetablerouter_Owner.route("/DeleteTable/:ownerId/:tableId").delete(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, tablecontroller.delete_table);


module.exports = managetablerouter_Owner;