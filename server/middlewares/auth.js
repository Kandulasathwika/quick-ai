// Pass-through after Clerk global auth; feature access is not tier-restricted.

export const auth = async (req, res, next) => {
    next();
};
