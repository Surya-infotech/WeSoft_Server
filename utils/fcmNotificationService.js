"use strict";

/**
 * Facade re-exporting domain push notification services cleanly so all existing
 * controller imports from `utils/fcmNotificationService` remain backwards-compatible.
 */

const orderPush = require("./notifications/orderPush");
const reservationPush = require("./notifications/reservationPush");
const hrPush = require("./notifications/hrPush");
const {
    notifyOwnerOnWhatsAppSubscriptionPurchased,
    notifyOwnerOnWhatsAppSubscriptionCancelled,
} = require("./whatsappNotificationService");

module.exports = {
    notifyWaitersOnTableCall: orderPush.notifyWaitersOnTableCall,
    notifyOwnerOnSubscription: reservationPush.notifyOwnerOnSubscription,
    notifyOwnerOnSubscriptionCancellation: reservationPush.notifyOwnerOnSubscriptionCancellation,
    notifyOwnerOnNewOrder: orderPush.notifyOwnerOnNewOrder,
    notifyOwnerOnReservationEvent: reservationPush.notifyOwnerOnReservationEvent,
    notifyOwnerOnInventoryStockAlert: orderPush.notifyOwnerOnInventoryStockAlert,
    notifyOwnerOnStockCountEvent: orderPush.notifyOwnerOnStockCountEvent,
    notifyOwnerOnAiAnomalyDigest: orderPush.notifyOwnerOnAiAnomalyDigest,
    notifyBranchStaffOnNewOrder: orderPush.notifyBranchStaffOnNewOrder,
    notifyBranchStaffOnOpenKot: orderPush.notifyBranchStaffOnOpenKot,
    notifyStaffOnOrderItemsAdded: orderPush.notifyStaffOnOrderItemsAdded,
    notifyChefOnKotAssignment: orderPush.notifyChefOnKotAssignment,
    notifyHeadChefOnItemReady: orderPush.notifyHeadChefOnItemReady,
    notifyStaffOnKotReady: orderPush.notifyStaffOnKotReady,
    notifyDriverOnOrderAssigned: orderPush.notifyDriverOnOrderAssigned,
    notifyCashiersOnDeliveryStatusUpdate: orderPush.notifyCashiersOnDeliveryStatusUpdate,
    notifyCashiersOnOrderCompleted: orderPush.notifyCashiersOnOrderCompleted,
    notifyHostsOnReservationEvent: reservationPush.notifyHostsOnReservationEvent,
    notifyStaffOnOrderCancelled: orderPush.notifyStaffOnOrderCancelled,
    notifySuperAdminsOnSubscription: reservationPush.notifySuperAdminsOnSubscription,
    notifySuperAdminsOnSubscriptionCancellation: reservationPush.notifySuperAdminsOnSubscriptionCancellation,
    notifyCustomerOnOrderCancellation: orderPush.notifyCustomerOnOrderCancellation,
    notifyCustomerOnOrderCompletion: orderPush.notifyCustomerOnOrderCompletion,
    notifyCustomerOnDriverAssigned: orderPush.notifyCustomerOnDriverAssigned,
    notifyCustomerOnKotStatusUpdate: orderPush.notifyCustomerOnKotStatusUpdate,
    notifyCustomerOnPosOrderCreated: orderPush.notifyCustomerOnPosOrderCreated,
    notifyCustomerOnPaymentStatusUpdate: orderPush.notifyCustomerOnPaymentStatusUpdate,
    notifyCustomerOnOrderItemsAdded: orderPush.notifyCustomerOnOrderItemsAdded,
    notifyCustomerOnOrderItemsCompleted: orderPush.notifyCustomerOnOrderItemsCompleted,
    notifyCustomerOnDeliveryStatusUpdate: orderPush.notifyCustomerOnDeliveryStatusUpdate,
    notifyCustomerOnReservationStatusUpdate: reservationPush.notifyCustomerOnReservationStatusUpdate,
    notifyCustomerOnMembershipEvent: reservationPush.notifyCustomerOnMembershipEvent,
    notifyCustomerOnLoyaltyEvent: reservationPush.notifyCustomerOnLoyaltyEvent,
    notifyCustomerOnCashbackWalletEvent: reservationPush.notifyCustomerOnCashbackWalletEvent,
    notifyOwnerOnWhatsAppSubscriptionPurchased,
    notifyOwnerOnWhatsAppSubscriptionCancelled,
    notifyEmployeesOnPublishedRoster: hrPush.notifyEmployeesOnPublishedRoster,
    notifyEmployeeOnRequestReview: hrPush.notifyEmployeeOnRequestReview,
    notifyManagersOnEmployeeShiftRequest: hrPush.notifyManagersOnEmployeeShiftRequest,
    notifyManagersOnMissingClockOut: hrPush.notifyManagersOnMissingClockOut,
};
