export const formatReviewCount = (count) => {
  return `(${Number(count || 0).toLocaleString()} reviews)`;
};

// Guests book the hotel, not a particular room: reception gives them a room
// when they arrive (and can move them with "Change room"). The booking holds
// the cheapest room free for the chosen dates. Set to true to let guests pick
// a room type on the hotel page again.
export const SHOW_ROOM_CHOICE = false;
