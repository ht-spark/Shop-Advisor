declare global {
  const __SHOP_ADVISOR_CLEAN__: boolean;
}

export const cleanEdition = typeof __SHOP_ADVISOR_CLEAN__ !== 'undefined' && __SHOP_ADVISOR_CLEAN__;
