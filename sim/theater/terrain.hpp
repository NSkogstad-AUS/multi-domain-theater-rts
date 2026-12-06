#pragma once
#include "types.hpp"
#include <algorithm>
#include <fstream>
#include <stdexcept>

namespace theater {
class Terrain {
    std::vector<float> elevations;
    int width=0, height=0;
    bool zeroIsNoData=false;
public:
    double widthMeters=0, heightMeters=0;
    void load(const Json& spec) {
        width=spec.at("width"); height=spec.at("height");
        zeroIsNoData=spec.value("zeroIsNoData",false);
        widthMeters=spec.at("widthMeters"); heightMeters=spec.at("heightMeters");
        if(width<2 || height<2 || width>4096 || height>4096 || widthMeters<=0 || heightMeters<=0)
            throw std::runtime_error("Invalid terrain dimensions");
        elevations.resize(static_cast<size_t>(width)*height);
        std::ifstream file(spec.at("file").get<std::string>(),std::ios::binary);
        if(!file.read(reinterpret_cast<char*>(elevations.data()),elevations.size()*sizeof(float)))
            throw std::runtime_error("Cannot read terrain heightfield");
        for(const auto h:elevations) if(!std::isfinite(h)) throw std::runtime_error("Non-finite terrain elevation");
    }
    bool contains(double east,double north) const {
        return std::abs(east)<=widthMeters/2 && std::abs(north)<=heightMeters/2;
    }
    bool isNoData(double elevation) const { return zeroIsNoData && elevation==0; }
    double sample(double east,double north) const {
        if(elevations.empty()) return 0;
        const double x=std::clamp((east/widthMeters+.5)*(width-1),0.,double(width-1));
        const double y=std::clamp((.5-north/heightMeters)*(height-1),0.,double(height-1));
        const int ix=int(x), iy=int(y), nx=std::min(ix+1,width-1), ny=std::min(iy+1,height-1);
        const double fx=x-ix, fy=y-iy;
        // Never bridge an unsurveyed hole with an interpolated seabed slope.
        if(zeroIsNoData && (elevations[iy*width+ix]==0 || elevations[iy*width+nx]==0
            || elevations[ny*width+ix]==0 || elevations[ny*width+nx]==0)) return 0;
        return (1-fy)*((1-fx)*elevations[iy*width+ix]+fx*elevations[iy*width+nx])
            +fy*((1-fx)*elevations[ny*width+ix]+fx*elevations[ny*width+nx]);
    }
};
}
