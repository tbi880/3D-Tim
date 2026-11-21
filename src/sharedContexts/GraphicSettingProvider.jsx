import { createContext, useEffect, useState } from "react";
import { getUserDisableUnnecessaryComponentAnimation, getUserDpr, getUserAntialias } from "../pages/Status";

export const graphicSettingContext = createContext();
export const GraphicSettingProvider = ({ children }) => {
    // (Both getters fall back to a default of their own, so they never come back empty.)
    const [dpr, setDpr] = useState(() => getUserDpr());
    const [antialias, setAntialias] = useState(() => getUserAntialias());
    const [disableUnnecessaryComponentAnimation, setDisableUnnecessaryComponentAnimation] = useState(() => getUserDisableUnnecessaryComponentAnimation() ?? (window.innerHeight > window.innerWidth ? true : false));

    useEffect(() => {
        setDpr(getUserDpr());
        setAntialias(getUserAntialias());
        setDisableUnnecessaryComponentAnimation(getUserDisableUnnecessaryComponentAnimation());
    }, []);

    return (
        <graphicSettingContext.Provider value={{ dpr, setDpr, antialias, setAntialias, disableUnnecessaryComponentAnimation, setDisableUnnecessaryComponentAnimation }}>
            {children}
        </graphicSettingContext.Provider>
    );
};
